# Recovery readiness report — 5 December 2026

## Evidence and Render access check — 5 December 2026, 17:22 UTC onward

The latest complete-suite log remains in the session evidence directory as
`no-skips-regression.log`. Recounting its per-file summaries gave **375 tests,
375 passed, 0 failed, 0 skipped, 0 cancelled**. Its SHA-256 is
`805310d0f1874d135b9bf943c67181cb72c731b661ea4779d9c23e0aa3ab8a14`.
The session evidence directory is not a committed release artifact; retain an
approved protected copy separately if longer-term preservation is required.

This report is untracked: an ordinary `git diff` does not include it. Its
added-file diff against `/dev/null` was inspected and checked for whitespace;
the existing tracked preparation and checklist diffs were also inspected.
The [provider handover](./STAGING-RENDER-PREPARATION.md#four-blocker-verification-handover)
prepares all four procedures without authorizing them. Older sections below
are historical even where they use terms such as "current" or "final"; the
most recent dated evidence and blocker assessment take precedence.

Read-only Render CLI checks authenticated successfully, listed **one
accessible workspace** and found **zero services in the active workspace,
including previews**. The accessible workspace is `My Workspace`; the owner
identified the intended service name as `propinet-global-api-staging`, matching
the template, but no such service appeared in that workspace. This does not
prove that no other account or service exists. No actual staging service, disk,
region, deployed revision or live configuration could therefore be confirmed.
The local Blueprint is a proposal,
not evidence of an existing service. Its first startup enables the backup
scheduler, which immediately attempts an R2 upload; deployment and that
external write each require appropriate separate owner authorization.

The four provider blockers remain **BLOCKED**. Gates 1–9 remain recorded as
owner-complete; this check does not reopen them. Gate 11 remains **CLOSED**.
The later staging HEAD and uncommitted changes are not the approved baseline
itself and need exact-candidate approval and an authorized path to an
immutable revision and matching CI before deployment. No commit, push,
deployment, provider configuration, billing, production, DNS, customer
traffic or payment change was made.

## Complete-suite skip investigation

The earlier 12 skips were missing test prerequisites, not reported test
failures. A fresh complete `npm test` with `REQUIRE_AGE_TESTS=true` and
`REQUIRE_POSTGRES_TESTS=true` passed **375/375, with 0 failures, skips or
cancellations**. The clean test environment used age 1.1.1 and age-keygen
from an existing local image and a temporary PostgreSQL 16 container with
synthetic credentials and database, published only on an ephemeral loopback
port. The required flags fail if those prerequisites are unavailable. The
temporary container and copied binaries were removed. The full log is
`no-skips-regression.log` in the session evidence directory. No test or
application code was changed to obtain this result.

The eight formerly skipped age-dependent tests all passed: encrypted export
and decryption; independent retention verification; scheduled backup restore;
encrypted transfer and readback failure handling; rejection of a restored
schema unable to start; two R2 adapter backup/readback and synthetic restore
tests; and real-recipient validation at staging startup. R2 in these tests
is a mock backed by synthetic local files, not a provider account.

The four formerly skipped PostgreSQL tests all passed: token-version schema
migration; circular foreign-key initialization on reopen; local API parity;
and atomic, single-use password reset. PostgreSQL remains a local compatibility
test rather than the staging database.

Reassessment using this fresh full-suite evidence:

| Blocker | Fresh evidence | Status and remaining dependency |
| --- | --- | --- |
| R2 recovery | Real age encryption, checksum, mocked upload/readback and synthetic independent-path restore passed. | **BLOCKED:** actual R2 permissions, upload, readback, independently held key and remote restore remain unverified; owner must identify and separately authorize the synthetic provider drill. |
| Render persistence | SQLite persistent-path restart, mount guard, scheduler and recovery tests passed locally. | **BLOCKED:** actual staging disk identity, capacity and persistence through an authorized Render restart are not established. |
| Independent alerts | Synthetic notification delivery and failure, redirect rejection, disk and stale-heartbeat alert tests passed. | **BLOCKED:** independently supervised monitoring, escalation and actual controlled recipient delivery have not been demonstrated. |
| Deployed rollback | Local maintenance and preserved-database rollback tests passed in this run; the previously documented two-image drill was not rerun. | **BLOCKED:** exact approved deployed image and matching backup, candidate-data reconciliation and an authorized deployed staging rollback remain unverified. |

These results do not prove provider behavior or the RPO/RTO. Gate 11 remains
closed and the 7 December launch remains conditional on external verification
and owner authorization.

## Four-blocker closure investigation

**Gate 11 remains CLOSED; launch on 7 December is not yet demonstrated
ready.** All four operational blockers below remain **BLOCKED** despite
successful local tests. The staging branch remains `release/staging-2026-12-01`
at `28c32c967a0d1ff62012c65188aef26db5c4bca0`; approved baseline
`f041ab17c902f0c98cc65fb91d3b284f6027d5b6` remains an ancestor.
Existing uncommitted changes were preserved.

| Blocker | Root cause, local corrections and evidence | External dependency and closure status |
| --- | --- | --- |
| R2 recovery | Actual account, bucket, credentials, protected checksums, recovery-host access and key custody are unverified. [R2 transfer](./scripts/transfer-r2-backup.js), [backup job](./scripts/run-sqlite-backup.js), encryption, retention and restore were inspected; no new reproducible R2 defect was demonstrated. A network-disabled container ran real age, mocked R2 upload/readback and synthetic independent-path restore successfully in the **88-test** recovery/alert selection. This is not a separate physical recovery host or a real R2 request. | **BLOCKED:** owner must identify and approve destination, restricted credentials, separate key custody, complete inventory and recovery host; separately authorize synthetic remote upload, verification, later retrieval, restore and retention evidence. |
| Render persistence | [Template](./deployment/render.staging.template.yaml) intends `/app/data/propinet.db`; SQLite WAL/SHM and lock sidecars sit beside that database, backup snapshots and status use `/app/data/backups`, and encrypted copies use `/app/data/encrypted-backups`. The mount guard verifies a writable mount, not its identity or survival on Render. A conflicting `BACKUP_DIR` was silently ignored by the scheduler. | **BLOCKED operationally; local configuration defect fixed:** [server](./server.js) now rejects a conflicting/nonabsolute `BACKUP_DIR` when staging backup is enabled; [startup regression](./test/staging-backup-startup.test.js) covers matching and conflicting paths. The mismatch test failed before the fix and passed afterward. The current isolated two-image Docker-volume drill verified synthetic data, integrity and clean shutdown across separate containers. Owner must identify the actual disk/service, measure headroom and separately authorize a synthetic Render restart. Local copies still grow without an approved deletion process. |
| Independent alert delivery | The monitor is not proven independently supervised or connected to a real recipient; its latest status can replace earlier failure evidence. Additionally, provider HTTP redirects could previously lead the notification code to report success without the intended endpoint accepting the request. | **BLOCKED operationally; local false-success defect fixed:** [notifications](./src/notifications.js) now rejects redirects for email and SMS, and [tests](./test/notifications.test.js) use a synthetic loopback 307 to prove that no redirected request is made and backup-alert delivery fails. The test failed before the fix. Successful and failing mock delivery paths passed; provider acceptance is not proof of recipient delivery. Owner must authorize independent supervision, controlled recipients, escalation and actual delivery/monitor-failure tests. |
| Deployed rollback | Previous deployed immutable image identity, matching backup, migration compatibility and provider recovery access are unverified. A prior server-file hash alone does not establish a complete image identity. Restoring an older backup must not silently discard candidate-era data. | **BLOCKED operationally; local drill passed:** a network-disabled, development-mode two-image drill initialized an older-image synthetic WAL database and online backup, started the candidate with HTTP 200 readiness and wrote a marker, then started the older image on a separate restored backup with HTTP 200 and integrity `ok`. The preserved candidate retained its marker and both processes shut down cleanly. Candidate image `sha256:f528f90eded7849ffc60dd3099b2b0be15db6541c031c204b40e6984d2dc25ab`; older local image `sha256:5e5fddc7540e304cd6cdd70a3d0f088685f017b42bbe2b9d6c598cfe926af5bf`. This does not prove that the older image is the approved deployed image or that it can open every newer schema. Owner must approve exact image digests, compatible backup and reconciliation plan, then separately authorize staging rollback and verification. |

### Test evidence and remaining limits

- Full clean-environment `npm test`: **375 total, 363 passed, 0 failed,
  12 skipped, 0 cancelled**. Host lacks age and PostgreSQL test configuration.
- Network-disabled container, real age, simulated R2 and synthetic notification
  recipients: **88 passed, 0 failed, 0 skipped** across backup, recovery,
  R2, alert, notification and staging-startup tests. The Git-ignore case was
  excluded from this container and passed in the full host suite. The eight
  age-dependent host skips ran in the container. A separate targeted startup
  run verified both configured matching and conflicting backup paths.
- Synthetic isolated PostgreSQL compatibility: **11 passed, 0 failed,
  0 skipped**, including all four PostgreSQL-dependent host skips. PostgreSQL
  remains deferred and SQLite remains the staging backend.
- Isolated frontend build and local Docker production-image build passed.
  Native ABI and index checks passed. Offline `npm audit --omit=dev` reported
  zero vulnerabilities using cached advisories; freshness remains unknown.
  `git diff --check` passed. Tests overlap and counts must not be added.
- Fresh synthetic rollback output is `closure-rollback.log`; full and recovery
  outputs are `closure-regression-final.log`, `closure-recovery.log` and
  `closure-postgres.log` in
  the session evidence directory identified in the next section. The
  dedicated synthetic volume was removed after the drill.

The [provider handover](./STAGING-RENDER-PREPARATION.md#four-blocker-verification-handover)
contains separately authorized synthetic verification procedures. Actual
RPO/RTO, provider billing, live notification receipt, deployed recovery and
the other launch security dispositions remain unverified. No production data,
provider writes, service restart, deployment, DNS or billing change, commit or
push occurred.

## Four-blocker remediation continuation

**Gate 11 remains CLOSED; readiness for 7 December is not established.**
The previously recorded approved baseline remains an ancestor of staging
HEAD `28c32c967a0d1ff62012c65188aef26db5c4bca0`. Existing uncommitted
changes were preserved. The following supersedes earlier results where they
differ; no actual provider operations were performed.

| Blocker | Precise cause | Local action and evidence | Remaining dependency / status |
| --- | --- | --- | --- |
| R2 recovery | The available process lacked R2 settings in the prior read-only check, and there is no evidence for the correct account, bucket, credentials, protected inventory or independently held recovery key. Mock storage cannot prove real upload, retention or independent retrieval. | Re-ran real-age backup, integrity, encrypted export, mock R2 readback, restore and readiness tests: **76/76** for the complete recovery selection. Fixed the redirect false-positive described below. | **BLOCKED:** owner must identify and approve destination, least-privilege access, key custody and independent host; separately authorize synthetic upload and independent download, checksum, restore, readiness and retention verification. |
| Render persistence | The active Render workspace previously listed zero service records. A writable mount check cannot prove the identity or persistence of the intended disk; local backup growth and actual disk headroom are unbounded/unmeasured. | Current mount and scheduler/shutdown tests passed in the **76/76** recovery selection. The prior two-image synthetic volume drill passed integrity, expected marker and HTTP 200 readiness after restart; it was not rerun in this continuation. | **BLOCKED:** identify the actual staging service and disk, establish capacity and monitoring, then separately authorize a synthetic restart and verify disk identity, marker, integrity and readiness before/after. |
| Independent alerts | Local status and adapters have no evidenced independent supervisor or actual delivery; a later successful backup can overwrite a previous failed-alert status, and a dead monitor cannot report its own death. | Current synthetic adapter, status, disk, stale heartbeat and alert-failure tests passed in the **76/76** recovery selection. No real notification was sent. | **BLOCKED:** owner must approve a separately supervised monitor, operators, recipient and escalation, and separately authorize controlled delivery and monitor-failure tests. Preserve independent failure evidence; do not rely solely on the latest local status. |
| Deployed rollback | The exact deployed previous image and matching backup are unverified. Local source-file hash equivalence does not prove complete image identity or a deployed rollback. Candidate-era data requires preservation and reconciliation. | Previously recorded isolated two-image drill started both images with HTTP 200 readiness, verified SQLite integrity and preserved the candidate marker; it was not rerun in this continuation. No live rollback occurred. | **BLOCKED:** owner must identify and approve exact immutable images and compatible backup, data-preservation and reconciliation plan, then separately authorize a staging rollback and evidence collection. |

### Local correction and tests

The [encrypted rehearsal](./scripts/rehearse-encrypted-sqlite.js) used the
default redirect-following HTTP client. A synthetic loopback 302 redirect to
another ready endpoint reproduced a false successful rehearsal before the
fix. The check now rejects redirects and retains the restored synthetic
database for inspection; the [regression](./test/sqlite-backup.test.js)
failed before the fix and passed afterward. The backup guide now states the
direct-response requirement. This closes the local false-positive only; it
does not prove a deployed recovery.

- Full `npm test` after the correction: **373 total, 361 passed, 0 failed,
  12 skipped, 0 cancelled**. Host lacks age and isolated PostgreSQL settings.
- Network-disabled container recovery selection after the correction, using
  real age and mock R2: **76 passed, 0 failed, 0 skipped**. This includes all
  eight age-dependent host skips. The Git-ignore case was excluded from the
  container and passed in the full host suite.
- Isolated synthetic PostgreSQL compatibility: **11 passed, 0 failed,
  0 skipped**, including all four PostgreSQL-dependent host skips. This run
  preceded the rehearsal-only correction; SQLite remains the staging backend.
  Counts overlap and must not be added.
- Isolated frontend production build passed before the rehearsal-only change;
  production Docker build passed after it using cached layers. Native ABI,
  index scan and dependency resolution passed. Offline `npm audit --omit=dev`
  reported **0 vulnerabilities using cached advisories**; current advisory
  freshness is unknown. The index guard is heuristic, not a full secret scan.
- Logs are `remediation-regression-final.log`,
  `remediation-recovery-final.log` and `remediation-postgres.log` in the
  session evidence directory identified in the next section.

The [staging preparation handover](./STAGING-RENDER-PREPARATION.md#four-blocker-verification-handover)
now sets out synthetic-only, separately authorized provider procedures using
the existing backup and recovery scripts. It does not activate or configure
them. The 24-hour RPO and 8-hour RTO, actual billing, provider-level access and
alert delivery remain unverified. Security exceptions and exact release
approval also remain outstanding. No deployment, external write, restart,
real notification, DNS or billing change, commit or push was performed.

## Release-readiness continuation — 5 December 2026

**NOT READY for the planned 7 December launch; Gate 11 remains CLOSED.**
The local candidate's recovery checks pass within the scopes below, but
provider recovery, persistence, alerting and deployed rollback are not
established. This section supersedes earlier results where they differ.
The branch remains `release/staging-2026-12-01` at
`28c32c967a0d1ff62012c65188aef26db5c4bca0`; approved baseline
`f041ab17c902f0c98cc65fb91d3b284f6027d5b6` remains an ancestor.
The candidate includes uncommitted changes and has not been approved as an
exact committed release.

### Blocker register

| Original blocker | Root cause | Corrective action | Verification command and actual result | Remaining dependency | Final status |
| --- | --- | --- | --- | --- | --- |
| Rehearsal could accept an incorrect readiness response | [Rehearsal](./scripts/rehearse-encrypted-sqlite.js) accepted any successful 2xx status rather than the required HTTP 200. A synthetic 201 response with a ready JSON body reproduced a false success. | Require exactly HTTP 200 and the existing ready body; add a regression and update the [guide](./DATABASE-BACKUP-RESTORE-GUIDE.md). | The named `encrypted transfer requires verified remote readback and preserves local files on failure` case in the recovery command below failed with “Missing expected rejection” before the fix and passed afterward. | None for this demonstrated defect. | **RESOLVED locally** |
| Synthetic SQLite encrypted recovery | Earlier evidence needed rechecking against the current worktree. | Re-exercised backup, checksum, real age encryption, mock transfer, decryption, integrity and readiness; no real R2 request. | The recovery command below passed **76/76**. It starts the application on loopback with a temporary copy of the restored database, checks HTTP 200 and ready body, then shuts down; it does not start directly on the retained restored file. | Provider-backed recovery and actual independently held keys remain unverified. | **RESOLVED locally; external recovery BLOCKED** |
| Real off-site recovery | Required R2 process configuration is absent; the adapter's local tests use mock storage. A complete independently protected inventory, actual bucket and key custody are unverified. | Rechecked process environment names without printing values and reran mock transfer/retrieval and encrypted restore tests. | `node --test test/r2-backup.test.js` as part of the recovery command below passed; read-only presence check found `R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_BACKUP_PREFIX`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` absent from this process. This does not inspect other secret stores or prove the account does not exist. | Owner must identify the approved account/bucket, least-privilege access, key custody and protected inventory; separately authorize synthetic upload/readback and independent-host download, integrity verification and restore. | **BLOCKED** |
| Render persistence and capacity | The active workspace listed no services, including previews. A writable mount check cannot establish provider disk identity; local backup accumulation has no verified capacity bound. | Rechecked the [template](./deployment/render.staging.template.yaml), local mount/shutdown tests and synthetic Docker-volume reuse. | `render services --include-previews --output json` returned **0 records in the active workspace**; local recovery suite passed. No other workspace or actual disk was verified. | Owner must identify the correct service and disk, establish measured headroom and independent alerting, and separately authorize a synthetic staging restart with before/after disk identity, marker, integrity and readiness checks. | **BLOCKED** |
| Independent monitoring and notification | In-process checks and mock alerts do not supervise the monitor itself or demonstrate actual delivery. | Re-exercised failure, stale-heartbeat, disk and mock-alert cases. | `node --test test/backup-alert.test.js test/sqlite-backup.test.js` within the recovery command below passed. | Owner must designate an independent monitor, operators and recipients, and separately authorize configuration and controlled delivery/escalation tests, including monitor-heartbeat failure. | **BLOCKED** |
| Compatible deployed rollback | Exact approved prior deployed image and matching backup are not identified; a local older image's matching server file does not establish whole-image identity. | Ran the two-image synthetic drill after the readiness fix, with disabled feature gates, loopback and an isolated volume. | The session's `docker run --rm -i --network none` inline Node drill started the candidate against the expected database, returned HTTP 200 readiness, preserved its post-release marker, and started the older image on a separately restored online backup with HTTP 200 and integrity `ok`. Both shut down cleanly. The complete inline command is in the session transcript, not a checked-in executable. | Identify approved immutable image digests, matching backup, migration compatibility and candidate-data reconciliation; separately authorize a real synthetic staging rollback. | **BLOCKED for deployed rollback; local drill passed** |
| Security and release controls | Legacy bcrypt prefix behavior, the default-admin policy exception and a bypassable pre-commit index guard are documented in the [security review](./SECURITY-REVIEW.md#release-staging-security-gap-assessment-3-december-2026). Local tests do not resolve account-reset policy or enforce review before a push. | Retained existing safeguards; ran the heuristic index scan and security regression. No credential migration or lockout policy was imposed without owner approval. | `npm run check:sqlite-index` and the full regression passed; index scan only covers recognized indexed artifacts and is not a comprehensive secret/history scan. | Owner/security must approve a safe legacy-account reset and default-admin disposition before real-account exposure; establish a controlled pre-push artifact review or independently enforced guard, and verify real reset delivery and proxy/rate-limit topology. | **BLOCKED for production / release promotion** |

### Commands, results and evidence

- Complete host suite: `env -i HOME=/tmp PATH="$PATH" npm test` from the
  staging worktree, after the fix: **373 total, 361 passed, 0 failed,
  12 skipped, 0 cancelled**. The host lacks `age` and the isolated
  PostgreSQL configuration.
- Recovery command inside a network-disabled container with real `age`, a
  read-only staging source copy and the image's native modules:
  `PROPINET_LOCAL_DEVELOPMENT=true AUTHENTICATION_ENABLED=true MARKETPLACE_ENABLED=true ENQUIRIES_ENABLED=true node --test --test-skip-pattern="generated backups, sidecars and partial copies" test/sqlite-backup.test.js test/r2-backup.test.js test/backup-alert.test.js test/staging-backup-startup.test.js`.
  **76 passed, 0 failed, 0 skipped.** The Git-ignore case is excluded from
  this container and passed in the full host suite. All eight age-dependent
  host skips were exercised. Mock R2 is not provider verification.
- PostgreSQL command inside a test container sharing only a network-disabled
  disposable PostgreSQL container's loopback namespace:
  `PROPINET_LOCAL_DEVELOPMENT=true NODE_ENV=development HOST=127.0.0.1 REQUIRE_POSTGRES_TESTS=true TEST_POSTGRES_URL=postgresql://synthetic:synthetic@127.0.0.1/propinet_test_synthetic TEST_POSTGRES_DATABASE=propinet_test_synthetic node --test test/auth-token-version.test.js test/postgres-parity.test.js test/postgres-password-reset.test.js`.
  **11 passed, 0 failed, 0 skipped**, including all four PostgreSQL-dependent
  host skips. This test precedes the rehearsal-only fix and does not change
  the SQLite launch selection.
- Production frontend: `NETLIFY=true PUBLIC_API_BASE_URL=https://api.example.invalid npm run build`
  in an isolated source copy: **PASS**, before the rehearsal-only fix.
  Production Dockerfile: `docker build -t propinet-final2-corrected:local .`
  after the fix: **PASS**, cached dependencies/layers, no deployment.
- `npm run check:native`, `npm run check:sqlite-index`, `npm ls --omit=dev --all --depth=1`
  and `npm audit --offline --omit=dev --audit-level=low`: **PASS**, zero
  reported vulnerabilities in the cached advisory data. Advisory freshness
  is unknown; current vulnerability-feed review is still required.
- Two-image drill used corrected local candidate image
  `sha256:eb1ad823d3ea8245551f737fbbb2544af77c155eb71932a7cdd2d7947d4bc21f`
  and older image
  `sha256:5e5fddc7540e304cd6cdd70a3d0f088685f017b42bbe2b9d6c598cfe926af5bf`.
  Its output is `final2-rollback-corrected.log` in the session evidence
  directory; the dedicated synthetic volume was removed. It does not prove
  production-mode startup, exact approved prior-image identity or deployed
  rollback.

These runs overlap; do not add their totals. Complete saved prior test logs
were inspected. The earlier `priority-recovery.log` had **6 failures** caused
by an incomplete temporary fixture and missing Git context; the corrected
`priority-recovery-retry.log` passed **76/76**. Earlier PostgreSQL logs show
four failures from an invalid synthetic database name, then one parity
failure caused by incompatible SQLite/PostgreSQL test settings; subsequent
corrected tests passed without weakening database selection. This
continuation's first PostgreSQL invocation omitted the password-reset file
and ran 10 cases; the corrected command above ran all 11. Earlier rollback
initialization failed because stdin was not attached; its corrected drill and
the current drill passed. These are not hidden successful first attempts.

The session evidence directory is
`/home/codespace/.copilot/session-state/305edc80-6b5c-42b7-be20-dc24e48f1f50/files`;
the current full, recovery and PostgreSQL outputs are respectively
`final2-regression-corrected.log`, `final2-recovery-corrected.log` and
`final2-postgres-complete.log`. These session files are not release artifacts.

The 24-hour RPO and 8-hour RTO remain unverified. Real R2 operations, real
Render restart, deployed rollback, real notifications, production access
and current-feed security audit were not executed. No production deployment,
DNS, billing or provider configuration change, commit or push occurred.
Owner approval is required for the exact release and separately for each
provider-side write, restart, deployment, notification or recovery exercise.

## Priority-one four-blocker reassessment

**Gate 11 remains CLOSED. The 7 December launch is not yet demonstrated
ready.** The following supersedes earlier conclusions where they differ.
PASS refers only to the explicitly identified local tests; the four
operational blockers remain BLOCKED, not resolved by simulation.

The staging branch is `release/staging-2026-12-01`, HEAD is
`28c32c967a0d1ff62012c65188aef26db5c4bca0`, and approved baseline
`f041ab17c902f0c98cc65fb91d3b284f6027d5b6` is an ancestor. The
31 modified/untracked paths were retained. All current changes, including
the later HEAD, require release approval; no commit or push was made.

| Blocker and original problem | Root cause and why prior evidence was insufficient | Fix and current test evidence | Remaining dependency and final status |
| --- | --- | --- | --- |
| Real off-site backup and restore | **Provider/access and operational:** the [R2 adapter](./scripts/transfer-r2-backup.js) and [transfer](./scripts/transfer-encrypted-backup.js) have mock readback evidence only. At least one required R2 environment value was absent; no R2 request was made. Bucket, permissions, credentials, lifecycle, complete inventory and independent key custody are unverified. A lost upload response can leave an object and retry can create another key; there is no remote listing or explicit remote-size comparison. Readback checksum checks do not prove provider configuration, inventory completeness or recoverability without the original host. | Real age and synthetic backup, encryption, integrity checks, mock R2 readback and independent-path restore passed in the 76-test local recovery run. A clock-rollback timing defect in the rehearsal was corrected as described below. No R2 configuration or remote objects were changed. | **BLOCKED:** owner must identify and authorize an approved destination, least-privilege access, separately held identity and protected inventory; then separately authorize a synthetic encrypted write, remote readback, retrieval on an independent host, checksum/decryption/integrity verification and isolated restore. Establish retry reconciliation, retention coverage and evidence without deleting remote objects. |
| Render persistence | **Provider evidence and capacity:** the [template](./deployment/render.staging.template.yaml) intends one instance and a disk mounted at `/app/data`; the database is `/app/data/propinet.db`, with backup and encrypted-backup directories beneath that mount. The [mount guard](./src/sqlite-mount-check.js) cannot identify the disk or prove an empty replacement was not mounted. The authenticated active Render workspace returned zero service records, not proof that no service exists elsewhere. A local volume or Docker build is not an actual Render restart. Local backup copies accumulate without automatic deletion or a demonstrated capacity bound. | Mount-guard, WAL, scheduler, disk-failure and shutdown tests passed locally in the recovery suite. The two-image drill below used separate network-isolated containers and a dedicated synthetic volume; data survived shutdown and reuse. No Render setting or disk was changed. | **BLOCKED:** owner must identify the correct staging account/service/disk and approve read-only verification of identity, mount, paths, permissions, capacity and independent backup. Separately authorize a staging-only synthetic restart: record disk identity and a synthetic marker and integrity before restart, restart the identified service, then verify the same disk, marker, integrity, readiness and alerts afterward. Establish measured growth, headroom and escalation without deleting backups. |
| Independent monitoring and alerts | **Operational/provider:** [recovery health](./scripts/check-recovery-health.js) and [backup alert](./scripts/backup-alert.js) generate and handle local failures, but no independently scheduled monitor, heartbeat supervision or real recipient delivery has been evidenced. A dead monitor cannot report its own death; later successful status may replace earlier failed-alert status. Mock delivery cannot prove actual notification, escalation or monitor availability. | The 76 local tests exercised simulated backup, stale heartbeat, disk, transfer and alert failures and their handling. No real notification was sent. The rehearsal timing defect below was fixed; it does not supply independent monitoring. | **BLOCKED:** owner must authorize and designate independent monitoring, operators and test recipients; configure supervision for readiness, backup age/failure, database/disk and transfer, monitor-heartbeat failure and escalation, then separately authorize controlled test alerts and verify receipt and recovery. No provider changes or real deliveries are authorized by this assessment. |
| Compatible deployed rollback | **Release identity and operational evidence:** the approved previous immutable deployed image, candidate image, matching database snapshot and real staging rollback procedure have not been independently established. A server-file hash match does not establish full-image identity, nor does local SQLite reopening prove a deployed rollback. Candidate-era data needs explicit preservation and reconciliation, not silent replacement. | A corrected network-isolated, synthetic two-image drill initialized an older-image database and online backup; the candidate reported `/api/ready`, wrote a post-deployment marker and shut down cleanly; an older-image process reported `/api/ready` on a separate restored backup. Both databases passed integrity checks and the preserved candidate retained the newer marker. Local images: candidate `sha256:666be6c4367662414afc044a2259f23151c03a6501e1538971eaf209e0473588`, older `sha256:5e5fddc7540e304cd6cdd70a3d0f088685f017b42bbe2b9d6c598cfe926af5bf`. The older image has a matching baseline server file but is not proven to be the complete approved release image. | **BLOCKED:** owner must identify and approve immutable deployed image digests, compatible schema/migrations, a known-good backup and a data-preservation/reconciliation plan, then separately authorize a synthetic staging rollback and readiness/integrity verification. This local drill neither deploys nor proves production-mode behavior or deployed compatibility. |

### Defect corrected

The [encrypted rehearsal](./scripts/rehearse-encrypted-sqlite.js) previously
could report a negative or understated snapshot age as success if the wall
clock moved backward between start and completion. It now rejects an earlier
completion time and retains the restored target for inspection. The
[regression test](./test/sqlite-backup.test.js) injects a backward clock,
asserts failure and verifies the restored synthetic database remains usable.
The [operator guide](./DATABASE-BACKUP-RESTORE-GUIDE.md) documents this
behavior and its limitation: an end-before-start check cannot detect every
clock adjustment or prove clock accuracy. The monotonic restore-duration
limit and database-selection safeguards remain unchanged.

### Fresh checks and limitations

| Check | Result and evidence |
| --- | --- |
| Complete Node regression after correction | **373 total: 361 passed, 0 failed, 12 skipped, 0 cancelled**, from `npm test`; synthetic tests only. |
| Real age, backup/restore, SQLite integrity, alerts, simulated R2 and staging startup after correction | **76 passed, 0 failed, 0 skipped** in a network-disabled container; includes the new backward-clock assertion and all 8 age-dependent host skips. The Git-ignore case was excluded from this container and passed in the full host suite. Mock transfers are not real-provider verification. |
| PostgreSQL compatibility | **11 passed, 0 failed, 0 skipped** using an isolated loopback synthetic PostgreSQL container earlier in this reassessment, including the 4 PostgreSQL-dependent host skips. PostgreSQL remains deferred and SQLite remains the staging choice. This run preceded the rehearsal-only correction. |
| Frontend build | **PASS**, isolated Netlify-mode build with a synthetic API origin, before the rehearsal-only correction. No frontend files were changed by that correction. |
| Docker build | **PASS** after the correction; image built locally with cached layers, not deployed. |
| Security/dependencies | Offline cached `npm audit --omit=dev --audit-level=low`: **0 reported vulnerabilities**; advisory freshness is unknown. Dependency resolution, native ABI check and heuristic Git-index artifact/credential scan passed earlier in this reassessment. Current advisory review and a comprehensive security review remain necessary; see [security review](./SECURITY-REVIEW.md). |
| Rollback/restart | **PASS locally** for the exact synthetic two-image scenario in the table; not a Render restart or deployed rollback. The temporary synthetic Docker volume was removed. |
| Git hygiene | Baseline ancestry and tracked `git diff --check` passed; untracked report is not covered by that Git whitespace check. |

Counts overlap and must not be added. All 12 host-skipped tests were exercised
in the separate age or PostgreSQL runs. An initial recovery-container attempt
failed because the temporary copy omitted application files and the Git test
was not excluded; the corrected run passed. An initial rollback attempt failed
because the initialization container was not attached to its input; the
corrected drill passed. These were test-harness errors, not evidence that the
earlier attempts passed.

Actual R2 writes/downloads and independent-host recovery, real Render service
restart, deployed rollback, actual alert delivery, production access and live
customer operations were **not executed**. The nominal 12-hour backup
schedule does not demonstrate the 24-hour RPO; the local drill does not
demonstrate the full 8-hour RTO. Actual provider usage and charges remain
unknown; existing estimates below are not bills.

Before Gate 11 can be considered, the owner must approve the exact release
candidate and relevant security exceptions, authorize the separately scoped
staging-only operations above, and review their recorded real-provider
evidence, independently observed alerts, capacity, recovery and timed RPO/RTO.
No deployment, DNS change, payment activation, customer traffic, provider
configuration change, real notification, billing change, commit or push was
performed. External writes, restarts and deployments remain subject to
separate authorization.

## Launch preparation reassessment — 5 December 2026, after 09:01 UTC

**Not ready for launch on 7 December. Gate 11 remains CLOSED.** Local tests
cannot establish real-provider persistence, off-site recovery or alert
delivery. The classifications and results in this section supersede earlier
sections. They use the requested categories: Verified, Defective, Locally
verifiable, Provider verification required and Owner authorization required.
Multiple categories apply where local and operational evidence differ.

### Changes and baseline

- The staging branch remains `release/staging-2026-12-01`, HEAD remains
  `28c32c967a0d1ff62012c65188aef26db5c4bca0`, and approved baseline
  `f041ab17c902f0c98cc65fb91d3b284f6027d5b6` remains an ancestor.
  The later HEAD and all uncommitted changes still need release approval.
- Inspected the complete changed/untracked file inventory, runtime and
  deployment configuration changes, the manual deployment workflow, and the
  recovery, approval, preparation and security records. The existing inventory
  below remains applicable. This is not an exhaustive security audit of every
  source file.
- **Defective, corrected:** the backup guide's post-restore checklist
  unconditionally instructed sign-in and listing access even though initial
  staging deliberately disables authentication and marketplace. The
  [guide](./DATABASE-BACKUP-RESTORE-GUIDE.md#6-after-restoration-verify)
  now checks disabled restrictions and reserves feature-enabled tests for a
  separately authorized isolated environment. No runtime control was changed.
- No additional runtime defect was demonstrated in this reassessment. Prior
  uncommitted code and documentation changes were preserved. Changes in this
  reassessment are limited to that guide and this report.

### Test results and exact scope

| Test | Classification | Result and evidence |
| --- | --- | --- |
| Full clean-environment Node suite, 35 files | Verified | **373 total, 361 passed, 0 failed, 12 skipped, 0 cancelled**. Host lacks age and isolated PostgreSQL configuration. |
| Recovery, backup, age, alert and R2 test files in a network-disabled container | Verified for local behavior; Locally verifiable / simulated for R2 | **76 passed, 0 failed, 0 skipped**. Exercises all 8 age-dependent host skips with real age and synthetic data; mock R2 is not real off-site storage. The Git-ignore case was excluded from this container and passed in the full host suite. |
| PostgreSQL-dependent tests against a temporary isolated loopback database | Verified locally | **11 passed, 0 failed, 0 skipped**, including all 4 PostgreSQL-dependent host skips. PostgreSQL application launch remains deferred; no safeguard was relaxed. |
| Local Docker-volume persistence across two container runs | Verified locally | First container created and cleanly closed a synthetic WAL database; a separate container read its synthetic marker and returned `integrity_check=ok` on the same temporary volume. This does not verify Render. The dedicated synthetic volume was removed after the exercise. |
| SQLite concurrency, restart and graceful shutdown | Verified locally | Full suite includes `SQLite serializes a concurrent query behind an active transaction`, SQLite adapter restart persistence, one-owner startup, server shutdown and interrupted-job cases. These use synthetic data, not a provider restart. |
| Offline vulnerability audit and repository guard | Verified locally with limitation | `npm audit --offline --omit=dev --audit-level=low` returned **0 vulnerabilities using locally cached advisory data**; its freshness is unknown. `npm ls --omit=dev --all --depth=1`, native SQLite ABI check, index artifact/credential scan and tracked whitespace check passed. The index guard is heuristic, not a complete secret scan or guarantee. |
| Frontend and Docker builds | Verified locally | Isolated offline Netlify-mode frontend build used a synthetic HTTPS origin; existing `dist` was preserved. Current Dockerfile build passed with cached layers; neither test deployed a service. |
| Compatible-image rollback | Verified locally for the tested pair; provider verification required | With network disabled, cached older image `propinet-review:local` initialized a synthetic database and a pre-release copy; cached candidate image `propinet-staging-release:28c32c9` reopened it and wrote a marker. The older image reopened the restored pre-release copy, verified its original marker and SQLite integrity, and preserved the candidate database. This tests database initialization and migrations, not HTTP readiness or a deployed rollback. The older image's `server.js` hash matched the approved baseline server, but this alone does **not** establish whole-image identity. The first attempt failed because `HOST` was not explicitly loopback; retrying with `HOST=127.0.0.1` passed. The dedicated synthetic volume was removed. |

The separate recovery and PostgreSQL runs overlap the full suite, so their
counts must not be added. All 12 host-skipped cases were exercised in those
separate runs. Real provider recovery, real notification delivery and actual
Render restart were not executed.

### Outstanding inventory and responsibility

| Item | Classification | Responsible action and evidence needed |
| --- | --- | --- |
| SQLite snapshots, WAL, checksums, real age, no-overwrite restore, interrupted operations and local rollback | Verified locally | Named recovery cases in the current 76-test run cover these synthetic scenarios. D11 below injects ENOSPC; it does not fill a real disk or prove all power-loss outcomes. |
| Scheduled backups and alert failures | Verified locally; Provider verification required | Scheduler/adapter and failure paths passed with synthetic adapters. Operator must establish an independent supervisor and prove actual backup, failure, stale-job, restore and low-space alert receipt and escalation. |
| Retention and deletion protection | Verified locally; Provider verification required; Owner authorization required | 7/4/3 selection and restoration with mock objects passed; local deletion is disabled. Operator must independently protect inventory and actual recoverable objects, verify provider permissions/lifecycle and establish coverage. No deletion is authorized. |
| Real R2 and recovery without original host | Provider verification required; Owner authorization required | Owner must authorize a synthetic encrypted write/readback and independent retrieval, key custody, checksum and restore exercise on an independent host. Mock R2 on the same machine is insufficient. Verify bucket, account, endpoint, permissions and lifecycle without publishing secrets. |
| Render disk identity and restart | Provider verification required; Owner authorization required | The mount guard verifies a writable mount but not its identity or whether an empty replacement was mounted. A separately authorized staging-only synthetic restart must verify disk identity, data survival, access, capacity and rollback. No service is currently verified by this work. |
| Unbounded local backup growth and safe headroom | Defective operational design; Provider verification required; Owner authorization required | Plaintext and encrypted copies accumulate without automatic deletion or a verified capacity bound. Do not delete backups to mask this. Owner and operator must approve a safe retention/independent recovery process, independent disk monitoring and an escalation/capacity response; measure actual growth and headroom. |
| Protected inventory and key custody | Provider verification required; Owner authorization required | Establish independently protected, complete inventory and separately held, recoverable identity; verify access and rotation without exposing secrets. |
| 24-hour RPO and 8-hour RTO | Provider verification required; Owner authorization required | Nominal 12-hour scheduler and local timing do not establish the targets. Perform and record a timed complete independent retrieval, restore, compatible application readiness and incident-response exercise. |
| Compatible prior-image rollback | Verified locally for a synthetic database and cached image pair; Provider verification required; Owner authorization required | The local pair exercised database rollback as described above; exact image identity, full application readiness, deployed recovery access and rollback are unverified. Identify the approved immutable image digest and matching backup, then separately authorize and validate the complete provider-side process. A matching server file hash is insufficient. |
| Security and access restrictions | Verified locally; Provider verification required; Owner authorization required | Synthetic suite checks launch and payment gates, auth, security headers and database access. Verify staging provider roles/MFA, trusted proxy, TLS, origins, monitored delivery and protected workflow environment. Existing legacy bcrypt prefix-collision and default-admin policy exceptions require owner-approved disposition before exposing real accounts; see [security review](./SECURITY-REVIEW.md#release-staging-security-gap-assessment-3-december-2026). |
| Dependency advisories | Locally verifiable | Offline cached audit found zero, but advisory freshness is unknown; a current authorized advisory review is still needed before release. |
| Exact release candidate and CI | Owner authorization required | Owner must approve the actual complete candidate and its restrictions. An uncommitted worktree cannot have an exact corresponding committed-SHA CI result. No commit, push or deployment is authorized here. |
| Frontend, domain and actual API | Provider verification required; Owner authorization required | Verify approved staging origins, real Netlify/API connectivity, TLS and CORS without changing DNS or contacting customers. |
| Actual costs and monitoring | Provider verification required; Owner authorization required | Account usage, charges, cost monitoring and responsible operator are unknown. Historical planning figures are not mandatory limits or, by themselves, Gate 11 blockers. Spending and subscription changes remain prohibited without separate authorization. |

Before any operational action, the owner must separately approve its exact
scope, synthetic-only dataset, operators, infrastructure, spending if any,
notification recipients and stop conditions. Provider-backed recovery,
independent monitoring, capacity and persistence, release approval and
demonstrated RPO/RTO remain launch blockers. Resolving them by 7 December is
not established. No production data or real backups were used; no deployment,
DNS, billing or provider configuration change, external notification, commit
or push occurred.

## Follow-up verification — 5 December 2026, 08:48 UTC onward

**Gate 11 remains CLOSED.** Reviewed the four staging approval and recovery
documents for consistent financial policy. Clarified two passages that could
have made cost review appear to block necessary verification, and removed a
historical cost-review item from the list of Gate 11 conditions. Historical
amounts are not mandatory ceilings; spending and deployment still require
separate owner authorization.

The staging template still specifies SQLite on one instance and disables
authentication, marketplace, enquiries and payments. Recovery, integrity,
independent monitoring and deployment approval requirements remain in place.
No runtime or security controls were changed in this follow-up.

- Offline synthetic recovery tests with real age and mock R2: **76 passed,
  0 failed, 0 skipped**. The Git-ignore case was excluded from this container
  because it lacks a checkout; it passed in the previous full host run below.
- Targeted launch restriction, payment, runtime security and staging workflow
  tests: **52 passed, 0 failed, 0 skipped**.
- The previous full regression and build results below remain historical
  evidence; they were not rerun for this documentation-only follow-up.

Remaining recovery verification is **BLOCKED** by the absence of authorized
real R2 evidence, a separately controlled recovery host and key custody,
independent monitoring and observed alert delivery, and a Render disk and
authorized restart test. RPO 24 hours and RTO 8 hours remain unverified. A
synthetic mock does not establish these controls. The owner must separately
authorize the required external writes, provider configuration, test alert
delivery, staging restart or deployment as applicable. A budget estimate alone
is not a blocker. No commit, push, deployment, DNS change or provider
configuration change was performed.

## Current assessment — 5 December 2026, 08:26 UTC onward

**BLOCKED — Gate 11 remains CLOSED.** Local recovery works with synthetic
data, real age encryption and simulated R2; actual off-volume recovery,
independent monitoring and disk persistence are not established. Actual costs
and usage remain unknown but a budget estimate alone is not a Gate 11 blocker.
The classifications in this section supersede the historical sections below.
They are: VERIFIED, LOCALLY VERIFIED, SIMULATED, UNVERIFIED, BLOCKED and FAILED.
Historical labels and counts below describe earlier runs, not current results.

### Baseline, scope and changes

The staging worktree is on `release/staging-2026-12-01` at
`28c32c967a0d1ff62012c65188aef26db5c4bca0`. The approved baseline
`f041ab17c902f0c98cc65fb91d3b284f6027d5b6` is an ancestor; the later
commit and existing uncommitted changes are not themselves approved.
`git diff --check` succeeded. This is a recovery-scoped assessment, not an
approval or a review of every non-recovery file.

This assessment added the synthetic restore disk-full regression in
[test/sqlite-backup.test.js](./test/sqlite-backup.test.js) and updated this
report. The injected failure did not reveal a runtime defect, so no recovery
runtime behavior was changed in this assessment. Previous fixes for status
timestamps, the retention verifier's backward-clock check, disabled pruning
and PostgreSQL test environment isolation remain in the worktree and are
described in the historical sections.

The complete current modified/untracked inventory is:

```
 M .env.example
 M DATABASE-BACKUP-RESTORE-GUIDE.md
 M Dockerfile
 M PRODUCTION-DATABASE-MIGRATION.md
 M PRODUCTION-DEPLOYMENT-GUIDE.md
 M SECURITY-REVIEW.md
 M STAGING-APPROVAL-CHECKLIST.md
 M STAGING-RENDER-PREPARATION.md
 M deployment/render.staging.template.yaml
 M scripts/backup-alert.js
 M scripts/prune-sqlite-backups.js
 M scripts/rehearse-encrypted-sqlite.js
 M scripts/run-sqlite-backup.js
 M scripts/schedule-sqlite-backup.js
 M scripts/sqlite-backup-status.js
 M server.js
 M test/backup-alert.test.js
 M test/postgres-parity.test.js
 M test/r2-backup.test.js
 M test/runtime-environment.test.js
 M test/sqlite-backup.test.js
 M test/staging-backup-startup.test.js
?? .github/workflows/staging-deploy.yml
?? RECOVERY-READINESS-REPORT.md
?? scripts/backup-retention.js
?? scripts/check-backup-retention.js
?? scripts/trigger-staging-deployment.js
?? scripts/verify-remote-retention.js
?? scripts/verify-staging-deployment.js
?? src/sqlite-mount-check.js
?? test/staging-deployment-workflow.test.js
```

### Current tests and builds

| Check | Classification | Actual evidence |
| --- | --- | --- |
| Complete `npm test` after the test addition | LOCALLY VERIFIED | 373 tests: 361 passed, 0 failed, 12 skipped, 0 cancelled. Clean environment, no provider credentials. |
| Recovery suite, real age, mock R2, network disabled | LOCALLY VERIFIED | 76 passed, 0 failed, 0 skipped. The Git-ignore case was excluded from this container because it lacks a checkout and passed in the full host run. This run exercised all 8 host age-dependent skips. |
| Loopback synthetic PostgreSQL | LOCALLY VERIFIED | 11 passed, 0 failed, 0 skipped; included all 4 host PostgreSQL-dependent skips. PostgreSQL application launch remains deferred; SQLite selection guards were not weakened. |
| Additional PostgreSQL security/local adapter suite | LOCALLY VERIFIED | 47 passed, 0 failed, 0 skipped, including overlapping tests. It does not establish production PostgreSQL readiness. |
| Netlify frontend build | LOCALLY VERIFIED | Built from a minimal disposable copy with `NETLIFY=true`, a synthetic HTTPS API origin and no network. The existing staging `dist` was preserved. |
| Docker build | LOCALLY VERIFIED | Normal build succeeded using cached dependency layers, without deployment. A network-disabled attempt failed to obtain uncached Debian indexes/packages; a fully uncached offline build remains UNVERIFIED. |
| Dependency, ABI and whitespace checks | LOCALLY VERIFIED | `npm ls --omit=dev --all --depth=1`, native SQLite ABI check, selected recovery script syntax checks and tracked `git diff --check` succeeded. |
| Vulnerability database audit | UNVERIFIED | No current vulnerability-feed scan or comprehensive security audit was performed; dependency resolution is not vulnerability clearance. |

The 12 host skips were all exercised in the separate runs above; do not add
overlapping test totals together. Actual provider recovery, live alerts, a
real Render restart and a fully independent host drill were not executed.
Only isolated synthetic fixtures were used; no deployment, restart, external
write, customer communication, DNS or billing change, commit or push occurred.

### Recovery drill matrix

Each result below is the actual result of the identified automated case in the
current host or container run. All fixtures and failures are synthetic.
SIMULATED identifies injected failures or mock-provider behavior; it never
means a real provider was tested. The identifiers are test names in
[SQLite tests](./test/sqlite-backup.test.js),
[R2 tests](./test/r2-backup.test.js) and
[startup tests](./test/staging-backup-startup.test.js).

| ID | Scenario and expected result | Actual result | Classification / evidence |
| --- | --- | --- | --- |
| D01 | Live WAL backup is consistent and passes integrity/foreign-key checks | Self-contained verified backup produced | LOCALLY VERIFIED — `backup of a live WAL database is consistent, verified and self-contained` |
| D02 | Encrypt a valid snapshot | New age ciphertext produced with recorded checksums | LOCALLY VERIFIED — `age export decrypts back to the verified SQLite backup` |
| D03 | Decrypt with the correct separate synthetic identity | Plaintext checksum matches snapshot | LOCALLY VERIFIED — same D02 test |
| D04 | Restore to an absent target without overwriting | Rows and checksum match; existing target preserved | LOCALLY VERIFIED — `verified backup restores to a new protected database without replacing the target` |
| D05 | Reject corruption | Corrupt database/ciphertext rejected without publication | LOCALLY VERIFIED for SQLite, SIMULATED for remote — `restore rejects invalid backups...` and `R2 adapter rejects plaintext, corrupted downloads and failed requests without damaging files` |
| D06 | Reject a missing backup/object | Failure without publishing a target | SIMULATED — `real R2 adapter executable transfers encrypted backup for independent synthetic restore` |
| D07 | Reject missing identity | Restore fails without a new target | LOCALLY VERIFIED — `encrypted transfer requires verified remote readback and preserves local files on failure` |
| D08 | Reject wrong identity | age decryption fails without a new target | LOCALLY VERIFIED — same D07 test |
| D09 | Interrupted backup | Abrupt termination leaves a gate that blocks unsafe startup/maintenance | SIMULATED — `terminated backup leaves a gate that blocks maintenance and startup` |
| D10 | Interrupted restore/rollback | Interrupted maintenance activation retains gate and original | SIMULATED — `killed maintenance process leaves a durable gate and preserved original`; arbitrary interruption of every restore instruction is UNVERIFIED |
| D11 | Insufficient disk | Injected ENOSPC fails backup and restore, without publishing a target or damaging the backup | SIMULATED — `backup job reports disk-full failure without publishing a snapshot`; `restore reports disk-full failure without publishing or damaging the backup`. No actual filesystem was filled. |
| D12 | Reject an invalid SQLite source | Failure without a backup or source change | LOCALLY VERIFIED — `invalid, missing and corrupt sources are rejected without leaving backups or touching the source` |
| D13 | Failed remote transfer | Failure, local copies retained, no success receipt | SIMULATED — `backup job uses R2 adapter readback and retains local copies on failed upload` |
| D14 | Failed downloaded verification | Mismatched/corrupt content rejected | SIMULATED — `R2 adapter rejects plaintext, corrupted downloads and failed requests without damaging files` |
| D15 | 7/4/3 verification | Selected synthetic points restored; incomplete/corrupt inventories fail; deletion disabled | SIMULATED — `independent retention verification restores every selected encrypted point and fails closed`; `count-based deletion is disabled for backups with or without receipts, including via CLI` |
| D16 | Backup alert and alert failure | Failure event emitted; failed adapter remains unhealthy | SIMULATED — `scheduler reports backup failure and alerts, including alert delivery failure` |
| D17 | Restart/shutdown behavior | Scheduler starts and stops cleanly; killed scheduler lock blocks unsafe restart | SIMULATED — `staging application starts and stops its scheduler on the SQLite disk`; `abrupt scheduler termination leaves a lock that prevents unsafe restart`. This is not a Render disk restart. |
| D18 | Recovery when original paths are unavailable | Synthetic data retrieved, decrypted, restored and integrity-checked | SIMULATED — `real R2 adapter executable transfers encrypted backup for independent synthetic restore`; same host and mock storage |

### Implementation and outstanding controls

| Requirement | Classification | Evidence and limitation |
| --- | --- | --- |
| SQLite safety and rollback | LOCALLY VERIFIED | D01, D04, D09–D12 and maintenance tests cover named cases, permissions, sidecars and preserved originals. Cleanup after power loss, actual full-disk behavior and arbitrary non-cooperating writers are not fully established. |
| Encryption and identity handling | LOCALLY VERIFIED | D02–D03, D07–D08 and ciphertext checksum tests use real age. Identity custody, key rotation/recovery and cleanup after an uncatchable process kill remain operationally UNVERIFIED. |
| Remote transfer | SIMULATED | [R2 adapter](./scripts/transfer-r2-backup.js) uses conditional creation, SHA-256 metadata, download validation and upload `ContentLength`; [transfer](./scripts/transfer-encrypted-backup.js) compares downloaded ciphertext to the original hash. The code does not perform an explicit remote size comparison or remote listing. Interrupted uploads can leave an object if the response is lost; retries use fresh keys. No real R2 request was made. |
| Retention and deletion | SIMULATED | 7 UTC days, 4 Monday-start weeks and 3 months are selected, with overlap permitted. Local planning is advisory and `--apply` is disabled. The verifier restores selected inventory points but cannot prove inventory authenticity/completeness or prevent direct/provider deletion. The other synthetic historical points reuse two snapshots. |
| Backup scheduling and failure handling | SIMULATED | [Server configuration](./server.js) starts immediately then every 43,200 seconds; tests exercise one retry on supported transient errors, alerts, timeout, locks and SIGTERM. A later healthy cycle can replace failed-alert status. A failed or dead host needs independent supervision. |
| Database, disk and backup-age checks | SIMULATED | [Health check](./scripts/check-recovery-health.js) and tests exercise integrity, stale status, disk check errors and alert failures. It is not independently scheduled or verified deployed. Planned disk warning below 300 MiB and critical below 200 MiB are not validated safe reserves. |
| Independent monitoring and owner receipt | BLOCKED | No independently configured uptime, readiness, dead-man heartbeat, owner delivery or escalation evidence. One email subject is used for recovery events; severity routing and independent monitoring of authentication, restarts, email and SMS delivery are UNVERIFIED. A process cannot alert on its own death. |
| Render persistence | BLOCKED | [Template](./deployment/render.staging.template.yaml) specifies one instance, `/app/data`, `/app/data/propinet.db` and `/app/data/backups`; server uses `/app/data/encrypted-backups`. The mount guard only checks a writable mount, not its identity or an empty replacement disk. The authenticated Render CLI listed one workspace and zero service records in its active workspace; no disk or deployed service was verified. Non-database persistent-file completeness is UNVERIFIED. |
| Real R2 account, bucket, endpoint, permissions, keys, lifecycle, usage and recovery | BLOCKED | No authenticated R2 account evidence was available or requested; no real upload, verification, download or restore occurred. Local credentials and provider permissions were not verified. |
| Frontend, domain and production API connectivity | BLOCKED | Synthetic build only; no actual Netlify-to-API connectivity, domain/TLS or production configuration tested. DNS remains unchanged. |
| Payment and launch restrictions | LOCALLY VERIFIED | Full regression passed and the staging template sets authentication, marketplace, enquiries and payment flags false. Actual provider configuration is not verified. |
| Gate 11 | BLOCKED | Critical external recovery, monitoring, persistence and release approvals below are missing; a budget estimate alone is not a blocker. |

### Cost, capacity and objectives

These are planning estimates, **not actual bills or actual account usage**.
The previously measured synthetic SQLite snapshot was 1,150,976 bytes and
its ciphertext 1,151,448 bytes: 472 bytes overhead for that particular
snapshot, not a bound for real data. Actual initial database size, maximum
snapshot size and growth are UNVERIFIED.

At two snapshots per day and 60 per 30-day month, unchanged synthetic sizes
would add roughly 69 MB off-site and 138 MB locally per month (plaintext plus
encrypted), before retries, WAL, receipts and growth. There is no automatic
cleanup or enforced capacity bound. The 7/4/3 selector is not a storage cap.
Restoration requires room for a decrypted partial and a restored copy, plus
any preserved original and sidecars; plan at least approximately twice the
snapshot size in scratch space *in addition* to the preserved original,
database/WAL growth and an independently determined safety reserve.

| Cost element | Classification | Indicative monthly / annual cost and uncertainty |
| --- | --- | --- |
| Render Hobby workspace + one 512 MB paid service + 1 GB disk | VERIFIED for published prices, UNVERIFIED for suitability and actual bill | $7 + $0.25 = $7.25/month, $87/year. [Render prices](https://render.com/pricing) include 5 GB workspace bandwidth, then $0.15/GB; taxes, extra domains, services and usage are additional. [Frankfurt](https://render.com/docs/regions) is listed. Capacity and access to a paid disk require provider verification. |
| Netlify | UNVERIFIED | [Free plan](https://www.netlify.com/pricing/) is $0 subject to its 300-credit limit and eligibility. Actual plan, credit usage and overage behavior are unknown. |
| R2 Standard | UNVERIFIED | [Published prices](https://developers.cloudflare.com/r2/pricing/): 10 GB-month, 1 million Class A and 10 million Class B free; excess $0.015/GB-month, $4.50/million A and $0.36/million B, rounded up by billing unit. Under shared free allowances the illustrative cost is $0, not proof of actual charges. A single billable Class A unit can exceed the former $2 planning figure. Infrequent Access has different charges and no free allowance. |
| Resend | UNVERIFIED | [Free plan](https://resend.com/pricing) is $0 for up to 3,000 emails/month and 100/day; paid plans begin at $20/month. Actual eligibility and delivered alerts are unknown. |
| Twilio | UNVERIFIED | Usage, destination, sender, carrier/registration and taxes are unknown. [US example](https://www.twilio.com/en-us/sms/pricing/us): outbound long-code SMS $0.0083/segment before carrier fees, with number and registration charges additional. The former combined $2/month figure is a planning estimate; paid SMS requires separate authorization. |
| Domain renewal, independent recovery host, monitoring, taxes and other provider charges | UNVERIFIED | Actual prices and account usage unavailable; these can make the complete total greater than the $7.25/month or $87/year minimum illustration. |

The former $10 Render, $2 communications, $2 backup and $15 R2 figures are
planning estimates, not mandatory ceilings or proof of actual charges. A
budget estimate alone must not prevent technically necessary verification or
block Gate 11. Separate authorization for spending and operational actions
remains required. Financial review should establish fixed recurring fees,
usage-based charges, services that can safely be disabled, unexpected-charge
risks, and who monitors usage and expenditure and how.

Render compute and disk incur recurring charges and bandwidth may incur usage
charges. R2 has storage and request charges; retry and billing-unit rounding
can create unexpected charges. Netlify may charge depending on plan and usage;
Resend paid plans and Twilio numbers may have recurring charges, with Twilio
message and carrier fees also usage-based. The current plans and charges are
UNVERIFIED. SMS or optional paid features may be deferred, but backup,
recovery and independent alerts must not be disabled without an adequate
approved replacement. Owner/provider billing dashboards, usage reports and
alerts are possible monitoring methods; none is verified configured. Obtain
dated account-wide usage, shared allowances, billing, tax, forecast and
monitoring evidence without exposing credentials. Alerts are not guaranteed caps.

The owner-recorded targets are RPO 24 hours and RTO 8 hours
([approval checklist](./STAGING-APPROVAL-CHECKLIST.md)). Both are BLOCKED:
the nominal 12-hour schedule and local timed restore do not prove a usable
off-volume point within 24 hours during failures, or end-to-end restoration,
application readiness, validation, owner response and rollback within 8 hours.
Failures, dead monitoring, inaccessible keys, missing inventory, limited
capacity and provider unavailability can exceed either objective.

### Exact external evidence and owner decisions

1. Approve the exact later commit and uncommitted release candidate, remaining
   non-recovery review, recovery roles, cost monitoring and incident process.
2. Provide or authorize read-only R2 account-wide configuration, bucket,
   endpoint, permissions, lifecycle, usage and billing evidence without exposing
   secrets. Establish protected, complete inventory and independent key
   custody; decide and verify protection of the last recoverable point. No
   deletion is authorized.
3. Separately authorize the external write needed to upload a synthetic
   encrypted object, followed by independent retrieval, both checksum checks,
   decryption, SQLite integrity and foreign-key validation, application
   readiness and a timed recovery drill. Record provider evidence and actual
   RPO/RTO; mock R2 is insufficient.
4. Approve an independent recovery host and alert/heartbeat provider, named
   recipients, severity and escalation. Separately authorize test delivery and
   demonstrate backup/restore, disk, stale job and monitor-death alerts.
5. Before any staging restart, separately authorize a synthetic persistence
   drill: record disk identity and a verified synthetic database marker, stop
   or restart only the approved staging service, verify the same disk and
   marker, test restore access and document rollback. Do not use production
   data, deploy or change DNS. Render documents that only mounted paths
   persist and [warns against disk-snapshot restore for custom databases](https://render.com/docs/disks).
6. Measure real approved staging data growth and safe headroom; arrange a
   non-destructive capacity response and verify account-wide projected costs,
   request rates and budget alerts. Resolve unbounded local backup growth.

Gate 11 remains closed until security, data integrity, recovery capability,
required operational evidence and owner authorization are established. Both
recovery objectives require demonstration. Financial review and monitoring
remain important, but an estimate by itself must not block necessary
verification or Gate 11. This report does not authorize deployment or spending.

## Historical report — superseded where inconsistent with the assessment above

## Decision

**NOT READY. Gate 11 remains closed.** This is a synthetic, local review, not
proof that a deployed service can be recovered. No production data was used.
The reviewed worktree is `release/staging-2026-12-01`, at
`28c32c967a0d1ff62012c65188aef26db5c4bca0`; the previously approved baseline
`f041ab17c902f0c98cc65fb91d3b284f6027d5b6` is an ancestor. The later HEAD
and uncommitted changes require the appropriate release approval.

## Final status — 5 December 2026

These are the current classifications. All older sections below are historical
and superseded where they differ. "Verified" for synthetic tests means only
the specified local behavior was verified, not provider operation.

| Item | Classification | Evidence or remaining work |
| --- | --- | --- |
| Approved baseline | **VERIFIED** | Approved commit is an ancestor of staging HEAD; later HEAD and uncommitted changes still require release approval. |
| SQLite backup, integrity, encryption, restore and rollback | **VERIFIED** | Synthetic SQLite and real age tests in an isolated container. No real data or provider-backed recovery was tested. |
| Retention selection, checksums and no-delete safeguard | **VERIFIED** | Synthetic 7/4/3 restore tests and disabled legacy deletion; direct or provider deletion remains possible. |
| Failed jobs, monitoring and alerts | **VERIFIED** | Local tests use injected failures and synthetic alert adapters. Actual delivery and independent supervision are not verified. |
| Backward-clock rejection | **FIXED AND VERIFIED** | The retention verifier rejects an observed backward clock movement; not all adjustments can be detected. |
| PostgreSQL parity test environment | **FIXED AND VERIFIED** | The old failure came from the container's inherited explicit SQLite backend. The test now isolates its local-adapter child configuration; the explicit SQLite/mixed-settings rejection has a regression test. |
| Local PostgreSQL adapter parity | **VERIFIED** | Tests run against an isolated synthetic loopback PostgreSQL instance; not production PostgreSQL or provider verification. |
| PostgreSQL application launch | **DEFERRED WITH REASON** | Approved staging is SQLite-only. Production PostgreSQL startup remains intentionally blocked until all application callers, schema, migration, security and recovery are integrated and separately approved. |
| Real R2 backup, retrieval, lifecycle, permissions and deletion protection | **BLOCKED BY EXTERNAL ACCESS** | With separate authorization, verify a synthetic object end to end, least privilege and independently protected backup history; no deletion is authorized. Mock R2 tests do not establish provider behavior. |
| Independent recovery host, inventory, key custody and monthly restore | **BLOCKED BY EXTERNAL ACCESS** | Owner must arrange separate infrastructure and custody, then verify protected complete inventory, access, recovery and supervised schedule. |
| Owner alerts and independent heartbeat | **BLOCKED BY EXTERNAL ACCESS** | Owner must authorize configuration and observed delivery and escalation for failures, missed checks and monitor death. |
| Disk identity, restart persistence and safe capacity | **BLOCKED BY EXTERNAL ACCESS** | Render disk identity, access after shutdown, restart persistence, growth and headroom require separately authorized staging evidence. Local mount and threshold tests cannot establish these. |
| Account-wide usage and historical $2/month backup target | **BLOCKED BY EXTERNAL ACCESS** | Actual usage and billing remain unknown. The historical figure is not a mandatory ceiling or Gate 11 blocker. |
| RPO/RTO, live schedule and incident response | **DEFERRED WITH REASON** | Requires owner-approved objectives and a timed complete independent rehearsal and monitoring plan. |
| Frontend build and Docker packaging | **VERIFIED** | Builds succeeded using synthetic frontend configuration and cached image layers; no real API connectivity or deploy was verified. Existing staging `dist` was preserved. |
| Domain/TLS and frontend connectivity to actual API | **BLOCKED BY EXTERNAL ACCESS** | Separately authorized provider/service evidence is required; DNS changes are prohibited. |
| Non-recovery repository review and release approval | **DEFERRED WITH REASON** | Recovery-focused review does not cover every outstanding repository file; owner must approve the exact reviewed candidate. |
| Gate 11 and deployment | **DEFERRED WITH REASON** | Critical operational evidence and owner approvals remain missing; Gate 11 is **CLOSED**. |
| Tagged main-worktree frontend file | **NOT APPLICABLE** | Recovery tests use staging's frontend file; main worktree was not modified. |

### PostgreSQL parity diagnosis

The previously reported parity failure was caused by the Docker image
environment setting `DATABASE_BACKEND=sqlite`: the test inherited it while
also specifying `LOCAL_POSTGRES_*`. A clean environment passed the original
test. The test now removes conflicting backend and deployment settings from
its child environment and explicitly checks that a mixed SQLite/local
PostgreSQL selection fails closed. No database-selection safeguard or
application code was changed. The development adapter is deliberately separate
from the unsupported production PostgreSQL application path. See
[production database migration](./PRODUCTION-DATABASE-MIGRATION.md).

### Final test and build evidence

- Full clean-environment `npm test`: **372 tests, 360 passed, 0 failed,
  12 skipped, 0 cancelled**, across 35 files. Eight age-dependent tests
  skipped on the host because age is unavailable; four PostgreSQL tests
  skipped because no database was configured for that host run.
- Final packaged recovery tests in a network-isolated container using real
  age and mock R2: **75 tests, 75 passed, 0 failed, 0 skipped**. The
  Git-ignore test was excluded because the container has no Git checkout and
  passed in the full host suite. These exercises include backup, encryption,
  restore, corruption, monitoring, retention and rollback with synthetic
  data; they do not prove real provider operation.
- The three PostgreSQL test files ran with the previously problematic Docker
  image environment against synthetic PostgreSQL on isolated loopback:
  **11 tests, 11 passed, 0 failed, 0 skipped**. This includes the four
  PostgreSQL cases skipped by the full host suite and the new fail-closed
  configuration test. An earlier unmodified test run with a clean environment
  passed **10/10**; the inherited-setting failure was the test setup issue
  explained above. This does not prove PostgreSQL production readiness.
- The Netlify frontend build passed offline in a disposable container using a
  synthetic HTTPS API origin. The existing staging `dist` was preserved.
  The Docker image built with cached dependency layers; offline checks verified
  Node v24.22.2, age/age-keygen 1.1.1, SQLite integrity and recovery adapter
  packaging. Neither build is a deployment.
- This follow-up changed `test/postgres-parity.test.js`,
  `PRODUCTION-DATABASE-MIGRATION.md` and this report. Prior staging changes
  were preserved. No production data, provider access, deployment, DNS,
  billing, secret or customer-data changes, commits or pushes occurred.

### Exact next actions requiring separate approval

1. Owner accepts the exact release candidate, remaining non-recovery review,
   incident contacts, RPO/RTO and rollback responsibilities.
2. Obtain read-only R2 account-wide usage, billing, lifecycle and permissions
   evidence and review the forecast; the historical $2 figure is not a ceiling.
   Do not provide credentials in this report.
3. Owner authorizes an independently controlled recovery machine, protected
   inventory and separate key custody, then a synthetic real-provider
   retrieval, restore, integrity and matching-application rehearsal.
4. Owner authorizes and verifies independent failure/heartbeat monitoring,
   alert receipt and escalation, and monthly restoration scheduling.
5. Owner separately authorizes any staging provider actions needed to verify
   disk identity, restart persistence, recovery access and measured capacity.
   No deployment, deletion, DNS or billing change is authorized by this report.

## Historical consolidated verification status — 5 December 2026

The following statuses and results are historical; see the final status above.
Simulation never proves a deployed provider or independent recovery host.

| Item | Status | Evidence, limitation or required action |
| --- | --- | --- |
| Approved baseline preserved | **VERIFIED** | Approved commit is an ancestor of staging HEAD; later HEAD and uncommitted work still require review and approval. |
| SQLite online backup, WAL, integrity and foreign keys | **VERIFIED WITH SIMULATION** | Synthetic SQLite tests exercise online backup, invalid databases, verification and failure paths. Actual production data was not accessed. |
| Encryption, checksums and no-overwrite restoration | **VERIFIED WITH SIMULATION** | Real age and synthetic snapshots were tested offline, including wrong keys and corrupt objects. Actual custody and data remain unverified. |
| Local rollback, interrupted jobs and locks | **VERIFIED WITH SIMULATION** | Synthetic maintenance and interruption tests verify preservation and gates. Arbitrary writers and provider recovery access are not controlled. |
| Retention period selection and recoverability checks | **VERIFIED WITH SIMULATION** | UTC 7/4/3 selection and restoration with mock storage passed; most synthetic records reuse two SQLite snapshots. Historical remote coverage remains unverified. |
| Retention verifier clock rollback | **FIXED AND TESTED** | Rejects an observed backward system-clock movement between start and finish. This cannot prove clock accuracy or detect every clock change. |
| Automatic deletion and last-good point | **VERIFIED WITH SIMULATION** | Local planner is advisory and legacy deletion rejects `--apply`; tests confirm no synthetic backup removal by it. This does not prevent direct filesystem or provider deletion. |
| R2 upload/readback and error handling | **VERIFIED WITH SIMULATION** | Mock adapter tests cover conditional upload, checksum validation, failed transfer and recovery. No real R2 request was made. |
| Real R2 backup, retrieval, lifecycle and least-privilege access | **BLOCKED BY EXTERNAL ACCESS** | With separate authorization, verify a synthetic object, checksum and restore, permissions, lifecycle rules and independently protected deletion safeguards. |
| Protected inventory and independently held key | **BLOCKED BY EXTERNAL ACCESS** | Owner must establish separate custody, access, authenticated completeness and recovery evidence; local file permissions alone cannot prove these. |
| Independent recovery host and monthly rehearsals | **BLOCKED BY EXTERNAL ACCESS** | Owner-approved separate machine, access and monitored schedule are needed to demonstrate recovery without the API host or volume. |
| Alerts for backup, recovery, disk and stale status | **VERIFIED WITH SIMULATION** | Synthetic adapters and injected failures verify events and failed-delivery reporting; actual owner receipt and escalation need separate evidence. |
| Actual alert delivery, missed-job heartbeat and monitor failure escalation | **BLOCKED BY EXTERNAL ACCESS** | Independently supervise the scheduler and checks, configure owner-approved delivery and verify receipt and escalation. A process cannot alert on its own death. |
| Safe disk capacity and limits | **NOT VERIFIED** | Threshold behavior is simulated; actual database/WAL growth, backup accumulation, response time and a safe cap require measurements. No automatic backup deletion is enabled. |
| Render disk identity, restart persistence and recovery access | **BLOCKED BY EXTERNAL ACCESS** | Mount guard is locally tested but cannot prove disk identity or prevent initialization on an empty replacement disk. Provider-side synthetic restart and access tests require separate approval. |
| R2 account-wide storage and usage | **BLOCKED BY EXTERNAL ACCESS** | Dated read-only usage/billing for all workloads, allowances, taxes and request classes remains missing. The historical $2 figure is not a mandatory ceiling. |
| Remote deletion protection and last independently restored point | **BLOCKED BY EXTERNAL ACCESS** | Verify separate custody, immutable/versioning or equivalent protection and provider permissions; no deletion is authorized. |
| Recovery time, data-loss objectives and application compatibility | **NOT VERIFIED** | Owner must set targets and record a full independently hosted retrieval, restore and matching-image rehearsal; local timing is not operational RTO. |
| Backup/recovery scheduling and monitored response | **NOT VERIFIED** | Scheduler logic is tested locally; actual schedule, independent health checks, alerts and incident response are not configured or verified. |
| Frontend build and API configuration | **VERIFIED WITH SIMULATION** | An offline clean-container Netlify build used a synthetic HTTPS API origin; real connectivity is not established and existing staging `dist` was preserved. |
| Docker packaging | **VERIFIED** | Current staging image built with cached dependency layers; packaged Node, SQLite, age, adapters and recovery tests were checked offline. This is not a deployment. |
| Previously skipped PostgreSQL parity | **NOT VERIFIED** | Four host skips were retried against a synthetic, network-isolated PostgreSQL instance; three passed and one failed because the parity test starts the application with local PostgreSQL settings that the current database selector rejects. See results below. Do not treat PostgreSQL parity as passed. |
| Current release candidate and outstanding repository review | **NOT VERIFIED** | Later HEAD and uncommitted work need approval and remaining non-recovery file review. Recovery-file review is not whole-repository approval. |
| Domain/TLS and frontend-to-real-API connectivity | **BLOCKED BY EXTERNAL ACCESS** | These require separately authorized provider/service evidence; no DNS changes are authorized. |
| Gate 11 and deployment | **NOT VERIFIED** | Gate 11 remains **CLOSED**; no release or deployment is authorized by this report. |

### Current tests and discovered issues

Historical results: the PostgreSQL failure described below was subsequently
traced to an inherited container environment and fixed as described above.

- Full host `npm test`: **371 tests, 359 passed, 0 failed, 12 skipped**.
  Eight skipped cases require age on the host; all eight passed in the
  network-isolated recovery container. Four require isolated PostgreSQL.
- Final built image with real age and mock R2, network disabled: **75 tests,
  75 passed, 0 failed, 0 skipped**. The Git-ignore case was excluded from
  the container because it lacks a Git checkout and passed on the host.
  Tests exercised backup, encryption, restoration, two distinct SQLite
  snapshots, checksum mismatches, retention, alert failures, interrupted
  jobs and rollback. Mock R2 is not real provider verification.
- Separately reran the three PostgreSQL test files against a synthetic local
  PostgreSQL container with no external network: **10 tests, 9 passed,
  1 failed, 0 skipped**. The four tests skipped on the host were executed:
  three passed and the API parity test failed. The first attempt used an
  incorrectly named test database and failed all four guards; the retry used
  the required isolated `propinet_test_*` name.
- The remaining PostgreSQL parity failure is a pre-existing, reproducible
  compatibility mismatch: `test/postgres-parity.test.js` starts the API with
  `LOCAL_POSTGRES_*`, while `src/async-database.js` rejects those settings
  for the application. This is not a SQLite recovery fix; no safeguards were
  weakened or backend behavior changed. The test/architecture mismatch needs
  separate review before PostgreSQL parity can be claimed or the release
  approved.
- Frontend build passed in a clean network-isolated container using a synthetic
  API origin. The existing staging `dist` was not touched. Current Docker
  image built successfully with cached dependency layers; an offline smoke
  check verified Node v24.22.2, age and age-keygen 1.1.1, SQLite integrity
  and required recovery adapters. This is not evidence of provider availability.
- Fixed `scripts/verify-remote-retention.js` to fail when the clock is earlier
  at verification completion than at start. Extended
  `test/sqlite-backup.test.js` with a synthetic clock-rollback regression;
  updated `DATABASE-BACKUP-RESTORE-GUIDE.md`. The check cannot detect all
  clock changes and is not a substitute for a trusted clock.
- No production data, real backups, R2 account, external notifications,
  provider configuration, billing, deployment, DNS, commits or pushes were
  touched. Synthetic database fixtures were isolated; no deletion of real
  backups was performed.

## Tagged frontend file and follow-up

- The tagged `/workspaces/propinet-global/index.html` is the main worktree's
  frontend HTML page. That directory is the `main` Git worktree; the approved
  release-staging worktree is the separate
  `/workspaces/propinet-release-staging-2026-12-01` worktree. The tag points
  outside staging because it names the former path; the reason it was tagged
  is not known.
- The external file is not needed for backup or SQLite restoration. An
  application readiness rehearsal uses staging application code; the image
  packages staging's own `index.html`, so no external file is needed.
- Staging has an equivalent frontend page at `index.html`. The files are not
  byte-identical: the external page has extra visible `TV` text before the
  currency note; staging does not. This is outside the recovery task and the
  external file was inspected read-only, not modified.
- The synthetic 7/4/3 verification test now includes two distinct SQLite
  snapshots encrypted with real age and rejects a selected point paired
  with the other snapshot's plaintext checksum. The remaining mock points
  reuse synthetic snapshots; timestamps do not prove historical real backups.
  Real R2, independent hosting and key custody, delivered alerts, actual
  disk capacity and account-wide cost remain unverified. No deletion of real
  backups, provider changes, deployment, DNS change, commit or push occurred.
- Follow-up synthetic recovery suites: host **76 tests, 68 passed, 0 failed,
  8 skipped** because age is unavailable there; offline container **75
  tests, 75 passed, 0 failed, 0 skipped**, with real age and mock storage.
  The container copied current staging scripts and tests into a clean
  directory using the existing release image's dependencies; the Git-ignore
  case ran on the host instead. This follow-up changed the synthetic test and
  this report, not recovery runtime code. No new runtime defect was found.

## Local recovery review — 5 December 2026

This follow-up reviews the recovery-related files individually; it does not
complete the earlier requested review of every other outstanding repository
file. Statuses below distinguish local behavior from operational evidence.

| Requirement | Status | Evidence or blocker |
| --- | --- | --- |
| Review backup, encryption, restoration, retention, monitoring and recovery components | **PASS** | Reviewed the files listed below, their integration and recovery documentation. This is a scoped recovery review, not a whole-repository approval. |
| Identify and correct local defects and documentation inconsistencies | **PASS** | Corrected nonpositive status and snapshot timestamps and inconsistent recovery instructions, described below. Further unknown defects cannot be excluded. |
| SQLite integrity, real encryption and decryption, isolated restore and failure handling | **PASS** | Packaged-image synthetic tests exercised WAL backup, integrity and foreign keys, age, checksums, absent-target restore, wrong keys, corruption, interruption and rollback. |
| 7/4/3 selection and non-deletion by repository retention tools | **PASS** | Synthetic calendar and restore tests verified selected points; planner is advisory and legacy `--apply` fails. These tools do not delete stored backups. |
| Independent protection against direct or provider deletion | **BLOCKED** | No immutable or separately protected real backup, provider lifecycle or access policy has been verified. Local tool refusal cannot stop direct deletion. |
| Alert, disk-monitor and heartbeat failure handling | **PASS** | Synthetic tests exercised failed adapters, injected disk-check failure, stale scheduler status and nonzero monitoring exit. This is not a live heartbeat or proof of notification delivery. |
| Recovery in a clean, offline environment | **PASS** | The built image's packaged code and dependencies were copied into a fresh container-local directory; real age and mock R2 tests recovered synthetic data after original paths became unavailable. One machine was used; no physically independent host or real provider was tested. |
| Docker packaging and dependencies | **PASS** | Final image built using cached dependency layers; offline smoke checks found age, age-keygen, SQLite native module, recovery scripts and executable adapters. A fully uncached offline build was **not** possible. |
| Documentation claims and test evidence | **PASS** | Current results and known limitations are recorded here. Earlier results below are historical, not evidence of provider operation. |
| Complete regression and relevant container tests | **PASS** | Full host suite and offline packaged recovery suite results are detailed below; PostgreSQL integration and host age tests had stated skips. |
| Real R2 integrity and actual usage | **BLOCKED** | Requires provider access and dated account-wide usage/billing evidence; no real R2 request was made. The historical $2 figure is not a mandatory ceiling. |
| Independent host, key custody, scheduled restoration, owner alerts and external heartbeat | **BLOCKED** | Requires owner-approved independent infrastructure, access, secure inventory and identity, scheduling, and observed delivery/escalation evidence. |
| Release and Gate 11 | **BLOCKED** | Provider-backed recovery, monitoring, disk identity/persistence and release approval remain unverified. Budget estimates alone are not blockers. Gate 11 remains closed. |

### File-by-file scope

- Backup and encryption: `scripts/backup-sqlite.js`,
  `scripts/run-sqlite-backup.js`, `scripts/schedule-sqlite-backup.js`,
  `scripts/export-sqlite.js`, `scripts/transfer-encrypted-backup.js`,
  `scripts/transfer-r2-backup.js`.
- Recovery and retention: `scripts/restore-sqlite.js`,
  `scripts/restore-encrypted-sqlite.js`, `scripts/rehearse-encrypted-sqlite.js`,
  `scripts/sqlite-maintenance.js`, `scripts/backup-retention.js`,
  `scripts/check-backup-retention.js`, `scripts/verify-remote-retention.js`,
  `scripts/prune-sqlite-backups.js`.
- Monitoring and protection: `scripts/check-sqlite-backup.js`,
  `scripts/check-recovery-health.js`, `scripts/sqlite-backup-status.js`,
  `scripts/backup-alert.js`, `scripts/check-sqlite-index.js`,
  `scripts/install-sqlite-hook.js`, `src/sqlite-instance-lock.js`,
  `src/sqlite-mount-check.js` and the recovery integration in `server.js`
  and `src/notifications.js`.
- Packaging, configuration and evidence: `Dockerfile`, `.dockerignore`,
  `.gitignore`, `.env.example`, `deployment/render.staging.template.yaml`,
  `test/sqlite-backup.test.js`, `test/r2-backup.test.js`,
  `test/backup-alert.test.js`, `test/staging-backup-startup.test.js`,
  `DATABASE-BACKUP-RESTORE-GUIDE.md`, relevant recovery sections of
  `PRODUCTION-DEPLOYMENT-GUIDE.md`, `STAGING-APPROVAL-CHECKLIST.md` and
  `STAGING-RENDER-PREPARATION.md`, and this report.

### Issues found and corrections in this follow-up

1. A status or snapshot time of zero or less could be accepted if an
   excessively large age limit was supplied. `scripts/sqlite-backup-status.js`
   now rejects nonpositive status times and, when snapshot-age checking is
   requested, nonpositive snapshot times. Added tests also exercise a stale
   scheduler status, injected `statfs` failure, and failed alert delivery.
2. The production guide incorrectly claimed no backup can remain after a
   failed command, and told operators to stop the API before establishing
   access to the disk and tools. Corrected both claims and clarified that
   optional encrypted scheduling and off-site recovery are not operationally
   verified. The backup guide now states that the advisory retention plan
   does not authorize deletion.
3. Independent supervision, recovery-host custody, remote deletion protection,
   actual account usage, a safe disk bound and real alert delivery remain
   **BLOCKED**; local tests cannot establish them. Local checks also cannot
   alert if the monitor itself dies, or authenticate an inventory. No
   additional automatic cleanup was implemented.

### Follow-up tests and evidence

- `npm test` in a clean environment: **371 tests, 359 passed, 0 failed,
  12 skipped, 0 cancelled**, across 35 test files. Eight skips require age
  on the host; four require a separately provisioned isolated PostgreSQL.
- Final packaged image, network disabled, synthetic data and mock R2:
  **75 tests, 75 passed, 0 failed, 0 skipped, 0 cancelled**. This includes
  the eight age-dependent cases. The Git-ignore case was excluded from this
  container because it lacks a Git checkout and passed in the host suite.
  The selected mock remote objects represent distinct synthetic timestamps
  but are copies of one encrypted synthetic snapshot.
- The final image built successfully. The first build with build networking
  disabled failed because package indexes were unavailable; the normal retry
  succeeded with cached dependency layers. Offline image checks reported Node
  v24.22.2, age and age-keygen 1.1.1, SQLite integrity `ok`, and present
  recovery scripts and executable adapters. Recovery script syntax and tracked
  diff whitespace checks passed.
- No production data, real backups, R2 account, external notification or
  provider-side controls were accessed. No deployment, DNS or billing change,
  commit, push or deletion of real backups was performed. Test fixtures and
  their synthetic files were cleaned up.

The owner actions and Gate 11 conditions below remain outstanding. In
particular, explicitly authorize read-only account-wide usage and billing
review; independent host, protected inventory, separate key custody and
synthetic provider-object recovery; least-privilege and deletion protections;
and supervised, end-to-end owner alert and missed-heartbeat tests. Actual
provider or infrastructure changes and any spending require separate
authorization. Do not share credentials in the report.

## Final recovery remediation

| Outstanding issue | Final status and evidence |
| --- | --- |
| SQLite backup, encrypted export, decryption, restore and rollback | **Synthetic pass.** Online backup, integrity and foreign-key checks, real age, no-overwrite restore, interrupted jobs and maintenance rollback passed. No provider-backed restore has been performed. |
| API/database unavailable | **Synthetic pass only.** A separate process recovered from mock storage after local source and backup paths became unavailable. Both processes and mock storage used one test machine. |
| 7/4/3 recoverability | **Synthetic pass; operational unverified.** The new independent verifier restores each selected object using a supplied inventory; it reports missing periods, missing/corrupt objects and wrong keys. Tested timestamps and objects were synthetic; actual remote periods remain unknown. |
| Deletion and last verified good point | **Partially remediated.** No automatic or R2 deletion was performed or enabled. The planner is advisory and the legacy count-based tool rejects all deletion, including receipt-less sets. This does not protect against direct filesystem deletion or provider policies. Durable independent proof and provider controls are still required. |
| Independent recovery dependencies | **Locally tested; operational unverified.** The recovery tool requires reviewed code, Node, compatible native `better-sqlite3`, age, download and alert adapters, protected inventory, separate private identity and scratch space. It does not require the API process. The real recovery machine and its scheduling, access, key custody and independently protected inventory do not exist as verified evidence. |
| R2 integration | **Mock pass; real R2 unverified.** Local tests cover conditional upload, readback, checksum metadata, corruption, failed uploads and separate-process recovery. No provider access, account data, paid action or real-object test was performed. |
| Backup, restore, disk, database and age alerts | **Synthetic pass; delivery unverified.** Failed size alerts and failed alerts followed by a successful retry now leave backup status unhealthy. Alerts require a separately configured adapter and independent heartbeat; real owner delivery is not verified. |
| Disk capacity | **Threshold test passed; operations unverified.** 300 MiB warning and 200 MiB critical are planning thresholds, not a proven safe bound. No monitor, hard cap or response is deployed. Unbounded backup accumulation remains a risk. |
| Budget | **Unknown.** R2 account-wide usage, shared free allowance and taxes are unavailable. The historical $2/month figure is not a mandatory ceiling. Estimates and necessary evidence appear below. |
| Scheduler, failures and retries | **Synthetic pass.** Tests cover immediate execution, exclusion locks, shutdown, timeout, failure alerts, retry and stale status. Death of the scheduler itself still requires an external heartbeat. |
| Recovery pass/fail/unverified | **Partially resolved.** The local checker refuses to assert recovery from receipts. The new verifier reports success only after restoring every selected object against supplied checksums. It cannot authenticate the inventory, detect omitted objects, verify provider immutability or prove ongoing availability. |
| Release compatibility and other review | **Incomplete.** Approved baseline is an ancestor; the later HEAD and uncommitted changes require separate review and approval. The earlier request to review all outstanding repository files remains incomplete; domain/TLS and mount identity remain unverified. |

### Changes made during final remediation

- `scripts/verify-remote-retention.js`: non-deleting 7/4/3 download,
  checksum, decryption and SQLite-restore verification from a private,
  separately supplied inventory. On success it records the selected points
  and inventory hash; failures alert and exit nonzero. It cannot authenticate
  the inventory or prove current provider permissions.
- `scripts/schedule-sqlite-backup.js`: records unhealthy status when a
  snapshot-size alert fails or a transient attempt's alert fails even if the
  retry succeeds. Later cycles may replace status; alert logs still require
  independent supervision.
- `scripts/prune-sqlite-backups.js`: legacy `--apply` is deliberately
  disabled for every set; the count-based dry run remains available.
- `Dockerfile`: packages the verifier; `test/sqlite-backup.test.js` tests its
  CLI and synthetic recoverability and the scheduler fix.
- `DATABASE-BACKUP-RESTORE-GUIDE.md`: explains inventory, dependencies,
  scratch handling, command usage and limitations.
- `RECOVERY-READINESS-REPORT.md`: this update.

### Previous remediation test results

- Full `npm test` completed successfully with an environment excluding
  provider credentials. Individual suites report their own skips; the host
  does not have age, and optional integration prerequisites are not all
  available.
- The final network-isolated container run executed 73 focused tests with real age and mock
  R2: **73 passed, 0 failed, 0 skipped**. The Git-ignore test was excluded
  because this isolated copy has no Git checkout and was covered on the host.
  The new verifier downloaded and restored all selected synthetic points and
  rejected stale or incomplete inventories, duplicate keys, missing and
  corrupted objects, and a wrong identity; its failure alert was exercised.
- The staging Docker image built successfully, and its packaged verifier loaded
  in an offline container. The temporary test image was removed. Script syntax
  and tracked diff whitespace checks passed. This is local evidence only, not a
  release deploy.

## Scope inspected

Reviewed SQLite snapshot creation, the scheduled job, transfer and R2 adapter,
age encryption, receipt and 7/4/3 selection, the legacy pruning tool,
decryption, isolated restore and readiness rehearsal, maintenance recovery,
backup status and health checks, notification adapter, staging configuration
and the [backup guide](./DATABASE-BACKUP-RESTORE-GUIDE.md). These components
were reviewed for this recovery exercise; the earlier request for a complete
review of every outstanding repository file remains incomplete.

## Verified locally with synthetic data

- Online SQLite backup checks integrity and foreign keys; encrypted transfer
  verifies readback against a SHA-256 checksum. Real `age` encryption and
  isolated restore passed in a network-isolated container using mock storage.
- A separate recovery process retrieved and restored a mock remote object
  after the synthetic database and both local backup directories were made
  unavailable at their original paths. A missing mock object failed without
  publishing a downloaded file. The fake storage and recovery process still shared
  the test machine: this is not a physically independent machine or real R2.
- Retention tests cover UTC periods, missing coverage, corrupt data, partial
  jobs and locks. The planner is advisory and does not delete. The legacy
  count-based tool now refuses every deletion attempt.
- Backup failure, restore failure, low-disk and snapshot-size events and alert
  delivery failures were exercised with synthetic notification adapters.
  The disk check was tested at and one byte below 300 MiB.
- The retention health check now exits nonzero and alerts even when local
  periods are complete, because remote availability and recoverability are
  not verified. The advisory planner explicitly reports
  `recoveryVerified: false`.

Previous focused tests: 67 passed and 7 age-dependent tests skipped on the local host; the
network-isolated container passed 73 tests with real age and mock R2, with
the Git-ignore test omitted because the container has no Git checkout. Syntax
and tracked-diff whitespace checks passed.
An additional 49 launch restriction, payment-gate and staging workflow tests
passed.

## Failed or incomplete controls

- Operational 7/4/3 recoverability is **not established**. Local checks rely
  on mutable, same-volume receipts. They cannot detect all missing objects,
  independently authenticate their inventory or prove that ciphertext can
  be decrypted. The new health check intentionally remains unhealthy.
- The scheduler keeps plaintext and encrypted local snapshots without an
  enforced capacity limit. There is no configured independent disk monitor,
  automatic billing monitor, verified provider cap or approved escalation.
  Disk exhaustion can stop database writes.
- An independently protected off-host inventory and evidence of the last
  independently restored good backup do not exist. Losing the API volume may
  lose the local object keys and checksums needed to identify recovery points.
- Protection against accidental or malicious deletion is incomplete: direct
  filesystem changes, R2 permissions and lifecycle rules are not protected by
  the legacy tool's dry-run-only restriction. Automatic backup deletion
  and R2 deletion remain prohibited in this exercise.
- The scheduler cannot alert when the API host or scheduler itself dies;
  rehearsal argument parsing or recovery-host death can also precede an
  alert. A separate heartbeat and independently monitored escalation are
  required. A later successful cycle can overwrite an earlier failed-alert
  status; independently monitor and retain the error event.
- The mount guard catches a missing mount but does not establish disk identity
  or prevent initializing a new database on an empty replacement disk.

## Not yet tested or configured

Real R2 bucket contents, lifecycle and permissions; account-wide usage and
billing; independent host, key custody and protected inventory; monthly
scheduled restore; owner delivery of backup, restoration and threshold
alerts; independent heartbeat; Render disk headroom and restart persistence;
and end-to-end recovery time are all unverified. A sent notification response
or a log entry is not proof that the owner received and acted on an alert.

## Capacity and costs

Actual Render disk use, real backup sizes and R2 account-wide usage are
**unknown**. No account data was accessed. The previous application-based
synthetic exercise measured a 1,150,976-byte database snapshot and a
1,151,448-byte encrypted snapshot. At 60 such successful backups a month,
without deletion, that is approximately 69 MB added off-site and 138 MB
locally per month; real growth, retries, WAL and temporary space are additional.
This is not a real workload forecast.

Proposed starting alerts for a 1 GB disk are less than 300 MiB free (warning)
and less than 200 MiB free (critical), checked at least every 15 minutes; the
existing tool supports one threshold per invocation, not the supervisor or
severity routing. Raise thresholds for measured workload and response time.
The existing single-snapshot warning is at 16 MiB. None of these establishes
a safe maximum or an enforced limit.

[Cloudflare's R2 Standard pricing](https://developers.cloudflare.com/r2/pricing/)
lists 10 GB-month, 1 million Class A and 10 million Class B operations per
month free across the account. Above allowances it lists $0.015/GB-month,
$4.50/million Class A and $0.36/million Class B, with billing-unit rounding;
direct egress is free. The synthetic workload could cost $0 if all shared
allowances are available. If Class A allowance is exhausted, a further
billing unit can cost $4.50, above the historical $2/month planning figure.
Other account usage, retries, failed requests, taxes and metered
services can add costs.

Proposed account-wide warnings: 8 GB-month, 800,000 Class A requests,
8 million Class B requests, or $1.50/month forecast backup charges. The former
$2 forecast is a review point, not a mandatory limit. These are not configured
and do not stop billing. For financial review, obtain a dated,
read-only provider usage and billing summary for the current period, all
buckets and workloads, storage class and daily peaks, Class A/B requests,
allowances, billing-unit rounding, taxes and other charges; add a conservative
forecast for remaining backups, retries, monitoring and restores. Do not
share credentials. Confirm whether any applicable provider-side cap exists.

For context, [Render's listed prices](https://render.com/pricing) imply
$7/month for `0.5c-512mb` plus $0.25/month for a 1 GB disk, or $7.25/month
and $87/year before workspace charges, usage and taxes. Real account prices,
communication, domain, monitoring and other costs remain unverified; this is
not a complete actual operating-cost total.

## Owner approvals and Gate 11 conditions

Before any provider action, obtain explicit owner approval for read-only
account evidence, separately controlled recovery access and key custody,
monitoring and notification arrangements, spending and any infrastructure
changes. No deletion, deployment, DNS change or billing activation is
authorized by this report.

Before asking to open Gate 11, establish and record:

1. Owner acceptance of the exact reviewed release candidate, restrictions,
   rollback owner, recovery objectives and incident contacts.
2. Sufficient measured disk headroom, response time and supervised warning and
   escalation procedures, including stopped processes and failed alerts.
3. A protected off-host inventory, separate private identity and access, and
   a monitored monthly restore process; demonstrate retrieval, decryption,
   integrity and application compatibility on a genuinely independent host.
4. Verifiable 7/4/3 remote coverage, checksum and recovery evidence, with
   least-privilege storage access and a separately approved protection against
   accidental deletion. No removal of the last verified recoverable backup.
5. Successful end-to-end owner alerts for failed backup, failed restore,
   storage thresholds and missed checks, including independent escalation.
6. Closure or explicit owner acceptance of remaining technical review,
   mount identity/restart, domain/TLS and other staging blockers.

Financial review should also cover account-wide R2 usage, forecasts and
cost monitoring, including a response for missing or stale data; the historical
$2 figure is not a mandatory limit, and an estimate alone is not a Gate 11 blocker.

Some provider-backed evidence may require a separately authorized staging
service and expenditure. If it cannot exist before Gate 11, the owner must
explicitly decide the order of approvals and required evidence; a synthetic
test must not be presented as a completed provider-backed recovery. Any
deployment remains separately prohibited until authorized.

## Changes in this exercise

- `scripts/backup-retention.js`, `scripts/check-backup-retention.js`,
  `scripts/backup-alert.js`: report and alert on unverified recovery.
- `test/sqlite-backup.test.js`, `test/r2-backup.test.js`,
  `test/backup-alert.test.js`: synthetic failure, independent-process and
  threshold coverage.
- `DATABASE-BACKUP-RESTORE-GUIDE.md`: owner checklist, thresholds and limits.
- `RECOVERY-READINESS-REPORT.md`: this report.

Earlier uncommitted staging work was preserved. No production deployment,
DNS change, provider configuration, billing activation, commit or push was
performed.

### Complete uncommitted worktree inventory at this review

The following includes changes that existed before this exercise, not just
changes made above:

```
.env.example
DATABASE-BACKUP-RESTORE-GUIDE.md
Dockerfile
PRODUCTION-DEPLOYMENT-GUIDE.md
PRODUCTION-DATABASE-MIGRATION.md
SECURITY-REVIEW.md
STAGING-APPROVAL-CHECKLIST.md
STAGING-RENDER-PREPARATION.md
deployment/render.staging.template.yaml
scripts/backup-alert.js
scripts/prune-sqlite-backups.js
scripts/rehearse-encrypted-sqlite.js
scripts/run-sqlite-backup.js
scripts/schedule-sqlite-backup.js
scripts/sqlite-backup-status.js
server.js
test/backup-alert.test.js
test/postgres-parity.test.js
test/r2-backup.test.js
test/runtime-environment.test.js
test/sqlite-backup.test.js
test/staging-backup-startup.test.js
.github/workflows/staging-deploy.yml
RECOVERY-READINESS-REPORT.md
scripts/backup-retention.js
scripts/check-backup-retention.js
scripts/trigger-staging-deployment.js
scripts/verify-staging-deployment.js
scripts/verify-remote-retention.js
src/sqlite-mount-check.js
test/staging-deployment-workflow.test.js
```

### Committed file differences from approved baseline to current HEAD

This list excludes the uncommitted differences above and does not imply the
later HEAD was approved:

```
.dockerignore
.env.example
.github/workflows/ci.yml
.gitignore
DATABASE-BACKUP-RESTORE-GUIDE.md
Dockerfile
README.md
SECURITY-REVIEW.md
STAGING-APPROVAL-CHECKLIST.md
STAGING-RENDER-PREPARATION.md
deployment/render.staging.template.yaml
package-lock.json
package.json
scripts/backup-alert.js
scripts/backup-sqlite.js
scripts/check-recovery-health.js
scripts/check-sqlite-backup.js
scripts/check-sqlite-index.js
scripts/export-sqlite.js
scripts/prune-sqlite-backups.js
scripts/rehearse-encrypted-sqlite.js
scripts/restore-encrypted-sqlite.js
scripts/restore-sqlite.js
scripts/run-sqlite-backup.js
scripts/schedule-sqlite-backup.js
scripts/sqlite-backup-status.js
scripts/sqlite-maintenance.js
scripts/transfer-encrypted-backup.js
scripts/transfer-r2-backup.js
server.js
src/admin-bootstrap.js
src/notifications.js
src/password-hash.js
src/runtime-environment.js
src/sqlite-instance-lock.js
test/admin-bootstrap-unit.test.js
test/admin-bootstrap.test.js
test/async-database.test.js
test/backup-alert.test.js
test/notifications.test.js
test/postgres-password-reset.test.js
test/r2-backup.test.js
test/runtime-environment.test.js
test/sqlite-backup.test.js
test/sqlite-index.test.js
test/staging-backup-startup.test.js
```

## Staging closure consolidation — 10 December 2026

This section consolidates the completed closure review. It does not reopen
approval Gates 1–9, authorize a release, or replace provider-backed evidence.

### Confirmed local defects fixed

1. The runtime R2 adapter accepted a syntactically valid prefix outside the
   staging namespace. It now requires the exact first path segment `staging`,
   including for direct adapter invocations that bypass deployment preflight.
2. Staging deployment preflight rejected production frontend origins but did
   not reject the documented production API origin. It now rejects production
   API hostnames before making a Render request.
3. Deployment verification did not inspect the deployed frontend or its
   browser-origin CORS path. It now verifies `/api-config.js` targets the exact
   approved staging API and confirms `/api/health` allows the exact approved
   staging frontend origin.

Focused regressions for these safeguards passed. Independent review found no
additional reproducible local defect in R2 isolation, backup/restore safety,
deployment verification, CORS, or monitoring logic.

### Fresh complete local verification

All formerly dependency-gated cases were executed locally with synthetic data,
an existing age 1.1.1 toolset, mock transfer storage, and a disposable
loopback-only PostgreSQL 17 container:

- 410 tests;
- 410 passed;
- 0 failed;
- 0 cancelled;
- 0 skipped.

The preserved transcript is `staging-no-skip-regression-2026-12-10.log` in the
session evidence directory. Its SHA-256 is
`d68b67b3d87e58dbece0363101225fca31272800e5cfc480daf7c3e697f698be`.
Git diff integrity, the index artifact/credential scan, Netlify production
build, workflow YAML parsing, and hosted-style `sudo -A` behavior also passed.
The disposable PostgreSQL container was stopped. This local result is not
evidence of exact-SHA GitHub Actions success until the complete candidate is
immutably committed and pushed under separate authorization.

### Remaining genuine blockers

- Verify the actual Render staging service, disk identity, capacity, mount
  ownership and restart persistence.
- Configure the approved R2 account, bucket, staging prefix, least-privilege
  access, real synthetic upload/readback and independent recovery.
- Configure independently supervised readiness, disk, backup-age, transfer,
  scheduler-heartbeat and delivery-failure monitoring with escalation.
- Configure and verify the approved Netlify origin, `PUBLIC_API_BASE_URL`, and
  matching Render CORS values.
- Verify age private-identity custody, escrow/recovery and revocation.
- Demonstrate provider-backed 24-hour RPO and 8-hour RTO.
- Approve the immutable release SHA, exact deployed rollback SHA/image,
  compatible backup and reconciliation plan.

### Required owner actions

- Authorize creation of the immutable candidate and its exact-SHA CI after the
  preserved uncommitted changes are reviewed.
- Approve staging-only operators, alert recipients, secrets, R2 destination
  and key custodians.
- Renew authorization for provider configuration, deployment and synthetic
  provider exercises.
- Resolve the legacy bcrypt/default-admin policy before importing legacy
  accounts; an initial synthetic-only staging database may remain isolated
  from that data.

Current Git state remains the staging branch at
`de3525664f3a93b60823e18c803c26347e522d64`, with 29 modified tracked files and
two untracked files preserved. No review change has been committed, and the
source `main` HEAD was not modified. Gate 11 remains closed because the
provider-backed and authorization evidence above is still outstanding.
