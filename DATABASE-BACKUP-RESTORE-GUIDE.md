# Database Backup and Restore Guide (SQLite)

Applies to the interim single-instance SQLite deployment. Never run these
steps against a real database until you have rehearsed them on a throwaway
copy that contains dummy data.

## Owner's recovery checklist

This is an incident guide, not permission to deploy or change a provider.
The independent recovery machine, protected inventory, alerts and access
described below are not yet configured or verified.

1. Contact the designated recovery operator. Record the time and what failed.
   If the API or disk may be damaged, do not restart repeatedly, delete files,
   replace the disk or change DNS. Preserve the existing database and its
   WAL/SHM files; they may contain the newest changes.
2. On the separate recovery machine, the operator obtains the encrypted
   backup from the approved storage using independently held access, the
   private age identity, and the separately protected inventory containing the
   backup's date, object key and two SHA-256 checksums. Never send the private
   key in chat, place it on Render, or use untrusted checksums.
3. The operator retrieves, decrypts and restores into a new isolated file
   using section 2. Verify both checksums, SQLite integrity and foreign keys,
   then test the matching application version on an isolated copy. If any
   step fails, stop and alert the owner; try an older independently verified
   point without deleting or overwriting anything.
4. Record the recovered snapshot time and duration. Changes made after that
   snapshot may be lost. Compare the age and total recovery time against the
   owner's approved recovery objectives; a successful download alone is not
   a successful recovery.
5. Before restoring service, obtain separate owner approval. The operator
   must stop and verify all database writers, preserve the original database
   and sidecars, follow section 3, and validate the recovered service before
   allowing traffic. Do not enable payments or customer features as part of
   recovery without separate approval.

If storage access, the identity, the protected inventory, compatible
application code or the operator is unavailable, independent recovery is
blocked; contact the owner and do not claim recovery succeeded.

## Files to know

| File | What it is | May be deleted? |
| --- | --- | --- |
| `propinet.db` | The database. | **Never** delete or overwrite it without a verified backup and a preserved copy. |
| `propinet.db-wal`, `propinet.db-shm` | SQLite WAL sidecars. They hold recent writes. | No. Remove only when restoring, and only with the database stopped and preserved. |
| `propinet.db.instance-lock` | One-process lock sidecar. Not data. | Only when stale (see below). |
| `backups/*.sqlite` | Backups made by the script. | No deletion is authorized by the current recovery preparation or advisory retention plan. |

## 1. Create a backup

```bash
node scripts/backup-sqlite.js
```

- Source: `--source <file>` or `DATABASE_PATH` (default `data/propinet.db`).
- Destination: `--dest-dir <dir>` or `BACKUP_DIR` (default: a `backups`
  directory beside the database).
- Example: `DATABASE_PATH=/app/data/propinet.db BACKUP_DIR=/app/backups node scripts/backup-sqlite.js`

The script is safe to run while the API is running. It opens the source
read-only, uses SQLite's online backup, so WAL content is included, and writes a
new file named `<db>.backup-<UTC timestamp>-<pid>-<random>.sqlite`. It then
makes the copy a single self-contained file, runs `PRAGMA integrity_check` and
`PRAGMA foreign_key_check`, and only then publishes it. It never overwrites an
existing file, removes failed partial files, sets mode `0600`, and reports its
SHA-256 without printing database contents. On failure inspect the destination:
an error can occur after publication, so do not assume no backup exists.

Backup holds the database's startup/maintenance gate until it finishes. Restore
to an absent target holds the same gate until publication, preventing updated
application startup at that path. Backup rejects existing hard-link aliases.
An API process also refuses to open a database with multiple hard links; remove
aliases after stopping users before restarting it. This blocks an alias created
after maintenance entry from starting a cooperating API process, but does not
isolate arbitrary filesystem or SQLite writers.
These controls do not block independently opened SQLite connections or
filesystem writers. A killed process may leave a stale `.maintenance-lock`:
confirm the owning operation has stopped, inspect partial files and preserve
them before an authorized operator removes the stale gate. Do not remove a
durable maintenance marker to bypass recovery.

For a snapshot during which SQLite writers are blocked, add `--pause-writes`.
The tool obtains `BEGIN IMMEDIATE` on a separate connection before beginning
the online backup and releases the transaction when copying finishes. It
fails if it cannot acquire the lock; writes already in progress may complete
before acquisition, competing writes may fail or wait, and reads may continue.
Local tests cover a competing writer and lock contention. This is **not** a
maintenance mode: writes may resume immediately after the snapshot, it does
not coordinate other files or independent non-SQLite writers, and it does not
keep applications stopped through a restore. Check application behavior and
provider filesystem locking before relying on it in staging.

For destinations inside this repository, Git ignores generated backup names,
their sidecars, and generated backup, restore and encrypted-export partial files,
including in custom destination directories. Arbitrarily named encrypted output
is not necessarily ignored. Inspect existing custom destinations for older or
manually renamed copies and sidecars before adding files. Ignore rules do not
protect files already tracked, files forcibly added to Git, renamed copies, or
copies outside this repository; keep backups outside repositories where possible
and review `git status` before staging.

Run `npm run check:sqlite-index` before committing. It scans every Git index
entry, including previously tracked and newly staged versions, rather than the
working-tree contents. It detects SQLite and WAL signatures regardless of
filename, plus known database, backup, sidecar and partial-copy names in custom
directories. It also checks indexed sensitive filenames and scans staged
content for recognizable private keys, provider tokens, connection URLs with
credentials and selected secret assignments. Example environment templates
are allowed by filename. It reports paths only and exits nonzero on findings or scan errors;
it never removes files or changes the index. Review findings safely: removing a
file from the index is a separate operator decision, not a backup deletion.

To install an optional local pre-commit guard, run:

```sh
npm run install:sqlite-hook
```

The installer respects Git's configured hook path and refuses to overwrite an
existing hook. To retain an existing hook, add this command to it manually:

```sh
node "$(git rev-parse --show-toplevel)/scripts/check-sqlite-index.js" || exit $?
```

The installer is opt-in and does not change Git configuration. The pre-commit
hook blocks a commit, not `git add`; staged artifacts remain in the index until
an operator removes them. Git does not install this hook automatically. Hooks can be bypassed with
`--no-verify`, disabled or replaced, and are not a server-side guarantee; use
an independently configured CI or server-side check where available. The scan
cannot identify encrypted or compressed copies, arbitrary renamed SHM files,
headerless or truncated data without a recognizable name, data outside the index,
or data already present in Git history. Filename matches may be false positives;
inspect them without exposing contents. Secret detection is heuristic: unknown
formats, split or encoded values, placeholders, and unchanged tracked content
can be missed. The guard recognizes age identity strings but is not exhaustive.
Example templates are still scanned when staged. Use independent
repository and server-side secret scanning and rotate any exposed credentials.
Scan errors must not be ignored.

Inside a container, run it where the database volume is mounted, and copy the
result to storage **outside** the database volume (see section 6).

## 2. Verify a backup

Without changing it:

```bash
node -e "const D=require('better-sqlite3');const d=new D(process.argv[1],{readonly:true,fileMustExist:true});console.log('integrity:',d.pragma('integrity_check')[0].integrity_check);console.log('foreign key violations:',d.pragma('foreign_key_check').length);d.close()" path/to/backup.sqlite
sha256sum path/to/backup.sqlite
```

Expect `integrity: ok` and `0` violations. Record the checksum and compare it
after every copy to another location. A monitoring system can run
`node scripts/check-sqlite-backup.js --backup <file> --max-age-hours <hours>`;
it exits nonzero for stale, future-dated, invalid or sidecar-bearing files.
The check uses file modification time and cannot prove an off-site copy exists.
Scheduling and alert delivery require separately configured external monitoring.

### Scheduler-ready backup job

After separate authorization and local rehearsal, an approved scheduler can
run `node scripts/run-sqlite-backup.js --source <database> --dest-dir <existing-private-directory> --export-dir <existing-private-directory> --recipient <age-public-key>`.
It creates and validates a backup, then encrypts it with the `age` executable.
The runtime image installs `age`; operator machines need their own installation.
It emits `sqlite_backup_local_complete` with paths
and checksums only after both steps succeed. Failures emit a JSON error on stderr
and exit nonzero; an already-created local backup is preserved on export
failure. If the backup changes between snapshot and encryption, the job fails
before transfer; inspect both local files and do not treat them as a matching
pair. A cleanup failure also fails the job; inspect the directory for a
published file and sensitive partials before retrying.

The job lock prevents overlapping instances and advisory retention planning using the
same backup directory, but does not coordinate manual backup commands. A crash may leave
a stale `.propinet-backup-job.lock`; verify no job is running before removing
only that lock. Serialize all backup and retention operations. The export
directory is merely a local path: local success does not prove off-volume
storage, transfer, remote persistence, or restore. Do not delete local backups
based solely on this event.

An optional `--transfer-command <absolute-path>` calls an operator-provided,
trusted executable without a shell. Its contract is `upload <encrypted-file>
<generated-object-key>` and `download <generated-object-key> <new-local-file>`.
It must use a private, approved external destination, securely configured
credentials and no-overwrite uploads, return nonzero on errors, and never
print credentials. The caller downloads the result to a private temporary
directory and checks its SHA-256 before reporting `sqlite_backup_transfer_verified`.
Use an externally supplied identity or secure credential file, not command-line
credentials. An optional Cloudflare R2 adapter is included at
`scripts/transfer-r2-backup.js`: set `R2_ENDPOINT`, `R2_BUCKET_NAME`,
`R2_BACKUP_PREFIX`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` securely in
the backup process environment, then select its absolute path as the transfer
command. The endpoint must be a Cloudflare account HTTPS R2 endpoint; region
is `auto`. Credentials must not be blank or contain surrounding whitespace.
Provision bucket-scoped credentials separately. Uploads use
conditional creation and downloads verify stored SHA-256 metadata; the job
also verifies downloaded ciphertext against its independently recorded digest.
The staging approval mode requires `R2_BACKUP_PREFIX` to begin with the
separate path segment `staging`; the runtime adapter rejects production prefixes.
No R2 account, destination, credentials, lifecycle or retention policy is
configured by this repository. Local tests use a mock; remote availability, access controls, retention,
failure domains and future retrieval remain unverified. A failed transfer can
leave a remote object; the local backup and encrypted copy are preserved.
After a successful readback, the job writes a mode-0600
`<backup>.receipt.json` beside the local backup with the snapshot time, local
filenames, both checksums and object key. If receipt creation fails, the job
fails and preserves the copies. An interrupted write may leave an incomplete
receipt. The receipt is neither signed nor independently replicated; losing
or modifying the volume may lose or invalidate the recovery inventory.
Protect and independently retain the inventory before relying on recovery.

An optional long-running scheduler is available:
`node scripts/schedule-sqlite-backup.js --source <database> --dest-dir <directory> --export-dir <directory> --recipient <age-public-key> --interval-seconds <seconds>`.
It runs immediately, then waits the interval after each job; it never overlaps
its own jobs. A snapshot failing with `SQLITE_BUSY` is reported and alerted,
and an adapter reporting a transient failure with exit code 75 is also reported
and alerted; each is retried once after one second unless shutdown is requested. Other failures
wait until the next scheduled cycle. A retry is not a substitute for independent
monitoring, and repeated failed cycles may retain partial or completed files.
The R2 adapter classifies network errors, timeouts, HTTP 429 and selected 5xx
responses as transient. Ambiguous failures may leave an uploaded object, and
a retry creates another unique object; neither local copy is removed.
Optional `--pause-writes`, `--transfer-command <absolute-path>`
and `--alert-command <absolute-path>` select the features above. The alert
adapter receives `sqlite_backup_failed` and `sqlite_backup_size_high` and must independently notify an
approved operator using externally configured credentials. Backup and alert
failures are logged; alert failure is reported separately. Use an independent
monitor for process death, hangs, stale backups, missing success events, alert
failure and failed transfers: this scheduler cannot alert when it is stopped.
Each backup cycle runs in a separate worker with a ten-minute deadline; timeout
or unexpected worker termination is reported as failure. On Linux the worker
process group is killed on timeout; inspect stale gates, locks and partial
files before retrying. Killing the scheduler itself can leave its worker running;
verify the worker has stopped before cleanup. The scheduler cannot report its
own death and needs independent monitoring.

The staging template opts in with `STAGING_BACKUP_ENABLED=true`. Any external
R2 transfer through the backup runner, scheduler, generic transfer helper, or R2 adapter also requires
`STAGING_BACKUP_R2_WRITE_APPROVED=true`. Missing approval fails before a backup
transfer command is started. Local backup creation without a transfer command
remains available for authorized recovery preparation. After the
application initializes SQLite, it starts the scheduler on the same mounted
data directory with a 12-hour interval, the R2 adapter, and persistent status.
It selects the bundled `scripts/backup-alert.js` adapter, which uses the
existing Resend configuration to notify the approved `BACKUP_ALERT_EMAIL`.
Set `BACKUP_AGE_RECIPIENT`, `BACKUP_ALERT_EMAIL`, and all five R2 variables
securely before startup. Other deployments can supply a different executable
absolute `BACKUP_ALERT_COMMAND`. For the bundled adapter,
`BACKUP_ALERT_STATE_DIR` must be the private backup directory. On startup, `age` checks the public recipient
by encrypting empty input; no private key or provider access is needed. Missing or invalid
configuration fails application startup rather than silently disabling backup.
The service creates private `backups` and `encrypted-backups` directories next
to the database. Other deployments remain unchanged unless explicitly opted in.
Successful cycles retain both the local SQLite backup and encrypted export;
neither the scheduler nor the staging template prunes them. The legacy local pruning
script is now dry-run only and does not delete SQLite backups, encrypted exports or R2 objects. Without
an approved and verified retention procedure for all copies and independent
disk-space alerts, these files can fill the persistent disk and interrupt
database writes. Do not delete copies merely to reclaim space: first confirm
the approved retention policy and recoverable off-volume backups.
At 16 MiB or more per encrypted snapshot the scheduler logs
`sqlite_backup_size_high` and calls the alert adapter with that event. A missing
or failed alert is logged separately and the cycle reports failure; status
records `sqlite_backup_alert_failed`, even when the backup itself succeeded.
A failed alert on a transient attempt also leaves the cycle unhealthy after a
successful retry. A later successful cycle can overwrite that status, so
independently monitor and retain alert-failure events. This is a planning warning, not a
limit, deletion trigger, R2 account-wide storage monitor or billing alert.
The bundled adapter records successful Resend acceptance in its private state
directory and suppresses repeats of the same event and recipient for 24 hours.
Different events or recipients are independent; failed delivery is not
suppressed. Acceptance is not proof of receipt. Concurrent attempts or stale
alert lock files fail explicitly; inspect the process and state before any
lock cleanup. State corruption, clock rollback, disk failure or inaccessible
state also fails the alert and must be monitored independently. A custom alert
adapter must implement its own deduplication. Separate monitoring hosts need
their own persistent private state; deduplication is not shared across hosts.
An exclusive `<database>.backup-scheduler-lock` prevents a second cooperating
scheduler. A crash can leave this lock and worker or backup-operation locks:
confirm every old process has stopped and inspect recovery state before
removing stale locks. Graceful shutdown waits for the current cycle, but the
application's 30-second shutdown deadline can force termination of a longer
cycle. Independent monitoring of status, scheduler death, stale backups and
alert delivery is still required; none is provider-verified.

Optionally supply `--status-file <absolute-path>` in a private, persistent
directory. It records running, failure or completed local/transfer status. An
independent monitor can run
`node scripts/sqlite-backup-status.js --status-file <file> --max-age-seconds <seconds> [--require-transfer]`.
Missing, running, failed, stale, future-dated, malformed or wrong-scope status
exits nonzero, including nonpositive status timestamps or, when snapshot-age
checking is requested, nonpositive snapshot timestamps; choose the maximum age to account for the configured interval
and worker deadline. Status writing fails rather than overwriting unrelated
existing files. Alert independently on `sqlite_backup_status_failed` and on
monitor or filesystem failure: an unwritable status file can retain an earlier
success until it expires. A recent status is not proof the scheduler remains
alive or that remote storage remains accessible. Status and alerts are not
configured or provider-tested.

For an independently scheduled freshness-only check, run
`node scripts/check-backup-freshness.js --status-file <absolute-file> --max-age-seconds <seconds> --max-snapshot-age-seconds <seconds> --alert-command <absolute-path>`.
It requires a verified transfer and both heartbeat and snapshot age limits,
reports a nonzero result and invokes the alert adapter on missing, failed,
invalid or overdue status. A running job can use its last successful transfer
for up to 11 minutes; a first run with no successful transfer is unhealthy.
Choose age limits consistent with the 12-hour schedule, 10-minute worker
deadline and approved recovery-point objective. The command reports whether
the alert adapter completed, not recipient delivery. Monitor its exit status,
execution heartbeat and alert failures separately.

An external scheduler must have a securely provided, current status file and
its own protected alert configuration and state. A file on the service's
private Render disk is not automatically accessible from an independent host;
no status export or external scheduler is created by this repository. Ensure
missing or stale status exports are detected, supervise the monitor itself,
and verify end-to-end delivery. Do not claim independent monitoring until that
path has been approved and tested.

For an independently scheduled health check, run
`node scripts/check-recovery-health.js --database <file> --status-file <file> --max-age-seconds <seconds> --max-snapshot-age-seconds <seconds> --min-free-bytes <bytes> --alert-command <absolute-path> --require-transfer`.
It checks SQLite integrity and foreign keys, available disk space and backup
status. It calls the trusted alert adapter with a fixed event name for each
failure and exits nonzero if a check or alert fails. It must itself be
supervised and monitored; it cannot report its own death or an application
restart. Configure a separate process/restart monitor, disk threshold, alert
destination and escalation path after authorization. Integrity checks on a live
database consume resources and must be scheduled appropriately. Local tests
use a synthetic alert adapter, not an actual notification service. Provider
redirects are treated as delivery failures; provider acceptance alone does not
prove that a recipient received the alert.

The optional `--max-snapshot-age-seconds` check uses the conservative recorded
start time of the snapshot, not completion time, to detect an older recovery
point. It cannot prove the remote copy remains available or measure actual
data loss. Measure RTO separately by timing a full, authorized recovery
rehearsal from incident declaration to verified service readiness. Compare both
measurements with owner-approved RPO/RTO targets; synthetic local timings are
not provider evidence.

Retention planning reports `verifiedLocalBytes` for validated backup,
encrypted-export and receipt sets; it does not include unrelated or interrupted
files and is not a disk usage or provider billing total. Use the independent
free-space check and an owner-approved threshold to monitor actual disk
headroom. Automatic deletion remains disabled: local receipts alone cannot
prove an independent recoverable copy. Investigate capacity and obtain
separate approval for a verified retention procedure before removing anything.

For a limited local decryption-and-restore rehearsal, use
`node scripts/rehearse-encrypted-sqlite.js --encrypted <file> --identity <private-key-file> --target <absent-isolated-file> --encrypted-sha256 <hash> --backup-sha256 <hash> --snapshot-start-ms <recorded-epoch-ms> --max-snapshot-age-seconds <seconds> --max-restore-seconds <seconds>`.
Alternatively, replace `--encrypted <file>` with `--download-command <absolute-adapter-path> --object-key <recorded-key>` to include retrieval through the trusted transfer adapter. The download is checked against the recorded ciphertext checksum before decryption.
Add `--alert-command <absolute-path>` to report rehearsal failures through a
trusted executable receiving `sqlite_restore_rehearsal_failed`. The executable
must have its own notification configuration on the recovery machine. An alert
failure is reported along with the restore failure; argument parsing failures,
process death and a missing scheduled run need independent monitoring.
Add `--check-readiness` for synthetic data only: it starts the application on
loopback with disabled feature gates using a temporary copy of the restored
database, requires a direct HTTP 200 and a ready response from `/api/ready`
without following redirects, and shuts it down. Startup migrations modify that
copy, not the restored file. The report's duration includes this check
when selected, but does not measure a staging deployment or a full incident.
It verifies both checksums and SQLite integrity and reports the snapshot age
and elapsed local restore time. Exceeding either limit fails; a restored file
is retained for inspection. Use the `snapshotStartedAt` recorded with that
specific backup, protected against tampering. This timing excludes incident
response, production-mode startup and image selection and therefore
is not an end-to-end RTO or proof of a provider recovery point.
The rehearsal also fails if the system clock is earlier at completion than
at the start, preserving the restored target. It cannot detect every clock
adjustment or establish clock accuracy.

Set cadence and monitoring thresholds according to the approved RPO. Logs contain
paths and checksums; restrict access and do not supply private keys as arguments.

## 3. Offline maintenance and restore

The optional maintenance command prevents cooperating application instances
from opening the configured database path while offline recovery is in
progress. It requires the updated application code, a writable local
filesystem with atomic exclusive file creation, one canonical database path
without hard links, and all application processes stopped before entry.
It does not stop a running application or block independently opened SQLite
connections, old application versions, filesystem writers, or use of aliases
created later. Stop and independently verify all such users before entry and
throughout recovery. Never assume provider disk access survives shutdown.

On an authorized recovery host using the same mounted disk and service user:

1. Stop all database users. Run
   `node scripts/sqlite-maintenance.js enter <database>`. Entry refuses an
   existing application instance lock or an active SQLite write transaction.
   The instantaneous SQLite check cannot detect idle connections or prevent
   writers from starting afterward. The durable `.maintenance-lock` blocks
   updated application startup, including when the database path is absent.
2. Verify backup, checksum and compatibility with the intended application
   image. Run `node scripts/sqlite-maintenance.js restore <database> <backup> <sha256>`.
   It validates a staged copy before moving the original and its sidecars to a
   unique private `.propinet-preserved-*` directory, then activates the copy
   without overwriting an existing target. Retain the output identifying the
   preserved directory. It does not choose, deploy or prove compatibility of an
   application image.
3. Keep the gate in place while verifying the database and coordinating the
   exact approved image. To roll back the database, make a verified
   self-contained SQLite backup of the preserved database with its sidecars
   intact and run the restore command again with its checksum.
4. Once the selected database and compatible image are approved, run
   `node scripts/sqlite-maintenance.js leave <database>`. This verifies the
   database before removing the gate. Start only the approved image and check
   readiness. Application startup remains blocked until leave succeeds.

An interruption may split the original database and its sidecars between the
target directory and the preserved directory, leave the target absent, and
leave a `.maintenance-operation` lock. A `.maintenance-incomplete` marker
records the preserved directory and prevents both another restore and leaving
maintenance; it may be empty if interrupted while being written. The gate
intentionally remains in place; do not start the API or open a potentially
split database. Confirm no recovery process is running, preserve all files,
and have an authorized operator reconstruct the original database and matching
sidecars on an isolated copy, then verify a self-contained recovery copy and
the intended target. Only after independently resolving the interruption may
the operator remove the incomplete marker and any stale operation lock before
retrying or leaving maintenance. Do not remove the maintenance gate to bypass
an error. This process was tested locally with synthetic data, including
forced termination; provider access and application image rollback are not
operationally verified.

### Before any restore: protect the original

1. Establish and verify a write pause, if a final recovery point is required.
   While backup tools and the disk are accessible, create, validate, and
   offload a fresh backup if possible. Writes after that snapshot may be lost.
   The optional SQLite snapshot lock ends before offload and cannot by itself
   prevent subsequent writes.
2. Before stopping anything, establish and verify a recovery method that gives
   access to the disk, backup and tools with all database users stopped.
   If access cannot be established, stop the procedure. Do not assume service
   SSH or the disk remains accessible after shutdown.
3. Stop all database users, including the API. **Move, do not delete,** the
   current files into a dated folder, for example
   `mkdir preserved-YYYYMMDD && mv propinet.db propinet.db-wal propinet.db-shm preserved-YYYYMMDD/`
   (also preserve any `-journal` file, omit sidecars that do not exist). Keep
   this folder until the restore has been verified for the retention period.
4. Rehearse the whole procedure on a copy in a separate directory first.

## 4. Restore

1. Stop the API and preserve the original database and sidecars. Ensure the
   target database path does not exist.
2. For an encrypted backup, run
   `node scripts/restore-encrypted-sqlite.js --encrypted <backup.age> --identity <private-key-file> --target <absent-database> --encrypted-sha256 <ciphertext-checksum> --backup-sha256 <plaintext-checksum>`.
   It checks the ciphertext, decrypts to a mode-`0600` partial file and uses
   the restore tool to verify the plaintext checksum and database before
   publishing the absent target. It requires `age` and both independently
   recorded checksums. A crash or cleanup error can leave plaintext partials;
   inspect and protect the private target directory. The identity file must
   be owned by the operator, mode `0600` or stricter, without links, and
   outside the encrypted file's directory. These checks do not prove separate
   storage or restrict copies elsewhere: use separately authorized key
   custody and access controls, and never store an identity in the repository,
   service image or backup storage. Actual custody and access remain unverified.
   This command does not prove all database users are stopped.
3. Alternatively, verify a plaintext backup (section 2) and its checksum, then
   restore without replacing an existing file:
   `node scripts/restore-sqlite.js --backup backups/<chosen>.sqlite --target /path/to/data/propinet.db --sha256 <recorded-checksum>`
4. The restore tool verifies the source and restored copy, refuses overwrite,
   refuses backup or target WAL/SHM/journal sidecars and a target instance
   lock, applies mode `0600`, and prints the resulting SHA-256 checksum. The
   optional `--sha256` verifies the copy against the recorded backup checksum
   before publication. Refusal of sidecars is not a substitute for stopping
   every writer: an absent lock cannot prove no other process is using SQLite.
5. Ensure the file is owned by the service user, then start the API and check
   `/api/ready`.

## 5. Stale instance-lock sidecar

If the API refuses to start with "an instance lock already exists" after a
crash, `kill -9`, out-of-memory kill or host failure:

1. Confirm **no** API process or container is running against this volume
   (`docker ps`, or the host's process list). Never remove it while one is
   running.
2. Remove **only** the sidecar: `rm /path/to/data/propinet.db.instance-lock`.
   Do **not** delete `propinet.db`, `-wal` or `-shm`.
3. Start the API again. The identity lock in the OS temp directory is cleared
   when the container is replaced, so it normally needs no action.

## 6. After restoration: verify

- `/api/ready` returns 200 and `/api/health` returns 200.
- Record the restore command output, resulting checksum and release version.
- Run the verification command from section 2 against the restored file.
- Compare table row counts and the newest record timestamps with the values
  you recorded before the incident or from the backup.
- With authentication and marketplace disabled, verify `/api/launch-config`
  still reports them disabled and their protected routes remain unavailable.
  Test sign-in and listings only in a separately authorized isolated
  environment where those features are intentionally enabled.
- Keep the preserved folder; delete it only after the owner confirms the
  restore.

## 7. Avoiding data loss during deployment

- Run exactly one API instance. Deploy by stopping the old container, then
  starting the new one against the same volume. Never run two at once.
- Take and verify a backup immediately before every release, and copy it off
  the volume before deploying.
- Mount durable storage at `/app/data`. An ephemeral disk loses everything on
  redeploy.
- Schema migrations run automatically at startup. If one reports that operator
  review is required, restore nothing; stop and investigate with the preserved
  backup.
- Roll back by restoring the pre-release backup (sections 3-4) and deploying the
  previous image, never by deleting the database. Record and retain the prior
  image and its matching backup before each release; validate compatibility
  before startup because startup can migrate the database. The scripts do not
  enforce image/schema compatibility. Report any writes lost after the snapshot.
- Maintain an operator-controlled record pairing the immutable previous image
  digest and source revision with the backup's plaintext and encrypted checksums,
  timestamp and schema/migration evidence. Rehearse that exact pair on an
  isolated copy before relying on it; never infer compatibility from matching
  timestamps or checksums. Stopping, disk access, image selection and restart
  remain provider-dependent operations requiring separate authorization.

## 8. Frequency and retention (recommended starting point)

### Capacity forecast and proposed retention, 5 December 2026

The owner requested 7 daily, 4 weekly and 3 monthly backups, encrypted
off-site storage, integrity checks, owner failure alerts and monthly isolated
test restores. **This policy is not fully implemented or operationally verified.**
The existing scheduler runs every 12 hours and retains its local files; the
existing pruning command does not implement this policy or clean R2 objects.
Do not treat the requested counts as an active deletion policy.

`node scripts/backup-retention.js --backup-dir <directory> --encrypted-dir <directory>`
produces an advisory plan only; it has no delete option. For the current UTC
day and six preceding UTC days, the current Monday-start UTC week and three
preceding weeks, and the current UTC month and two preceding months, it picks
the newest recorded snapshot in each populated period. A snapshot can cover
multiple periods. Missing periods are reflected in the `available` counts,
not manufactured; the latest locally checked point remains selected even
when all periods are empty. This does not guarantee seven, four and three
available recovery points.

The planner takes the backup job lock, validates receipt format and times,
checks every listed local SQLite snapshot and both local checksums, and
refuses missing receipts, malformed receipts, SQLite sidecars and recognized
interrupted partials. It cannot verify current R2 contents, account-wide usage,
billing, receipt authenticity, decryption or independent recoverability. Its
candidate list is **not authorization to delete**. It does not account for
unlisted remote objects or non-cooperating writers. Failed jobs and older
backups without receipts require investigation, not automatic deletion. No
automated cleanup or protected proof of the last independently restored
backup exists.

For a separately supervised local check, run
`node scripts/check-backup-retention.js --backup-dir <directory> --encrypted-dir <directory> --alert-command <absolute-path>`.
It exits nonzero and calls the alert adapter with `sqlite_retention_incomplete`
when local periods are missing, or `sqlite_retention_check_failed` if local
verification fails. Even when all 7/4/3 local periods are present it exits
nonzero with `sqlite_retention_recovery_unverified`: it cannot establish
current remote availability, independently protected checksums or successful
decryption. The separate planner returns `recoveryVerified: false`. Alert
delivery failure is reported too. The current UTC day, week or month can
be empty until that period's first snapshot; a new installation also needs
time to accumulate historical periods. Schedule checks after an expected
snapshot and treat missing historical periods as a real coverage gap rather
than suppressing them. A scheduler and independently monitored alert delivery
are not configured. Local completeness is not proof of off-site availability,
successful decryption or verified recovery. If both a snapshot and its receipt
disappear, this local inventory cannot detect the loss directly; compare it
with a separately protected inventory and verified remote copies.

For an independently controlled recovery machine, the separate command
`node scripts/verify-remote-retention.js --inventory <file> --identity <private-file> --download-command <absolute-adapter-path> --max-inventory-age-seconds <seconds> --alert-command <absolute-alert-path>`
checks every selected 7/4/3 point by downloading, comparing both recorded
checksums, decrypting and restoring it to a new temporary SQLite file, and
running SQLite integrity and foreign-key checks. It exits nonzero and calls
the alert adapter with `sqlite_retention_check_failed` on failure. Invalid CLI
arguments, killed processes and missed runs require separate monitoring. It
deletes only its own temporary download and restore files, not backup objects;
an interrupted job or cleanup error may leave sensitive scratch files, which
require secure operator inspection. Its output includes object keys, checksums
and an inventory hash: protect this evidence. The report proves only the
selected objects could be restored at that time, not that data is current,
application-compatible, immutable or continuously available. Decryption
requires the identity to be outside the tool's temporary download directory.

The private, independently protected inventory is JSON with `version: 1`,
`generatedAt` in epoch milliseconds, and `records`: an array containing
`snapshotStartedAt` (epoch milliseconds), `objectKey`, `encryptedChecksum`
and `backupChecksum` for each recovery point. Object keys and checksums must
be copied from independently authenticated records and reviewed by the owner;
do not manufacture evidence from an unverified receipt. The file must be
owned by the recovery user, mode 0600, without links, and at most 1 MiB;
inventory creation, authenticity, completeness, custody and replication are
not automated. `generatedAt` must be current, after all listed snapshots;
the chosen maximum age must reflect an approved monitoring schedule. A missing
or stale inventory, missing period, missing object, checksum mismatch or wrong
identity fails rather than falling back to another point. This command uses
the system clock and rejects a backward movement between its start and finish;
it cannot detect every clock adjustment or prove clock accuracy. This command uses
one identity for all selected points; key rotation requires a tested approach.
Each run can make up to 14 download requests and decrypt up to 14 snapshots;
include retrieval, scratch space and request charges in the cost forecast.
It requires separately installed Node, age, this reviewed code, compatible
native `better-sqlite3` and an approved download adapter on the recovery host.
Neither it nor the local checker is scheduled or connected to an actual owner
alert. Check the matching application version separately on an isolated copy.

The older count-based pruning tool now rejects `--apply` for all sets,
including backups without receipts. This safeguard is not immutable storage
and does not prevent direct filesystem operations, remote deletion or
provider lifecycle rules. No deletion is authorized by the retention check.

Capacity was measured using the release image, an isolated container without
network access, an application-created synthetic database, SQLite's online
backup, `age` encryption and restoration to an isolated target. No real staging
or customer database was accessed. The populated fixture added 1,000 synthetic
users, 1,000 listings and 1,000 messages in one transaction. The database
also contained the application's initial schema and seed data:

| Synthetic measurement | Bytes |
|---|---:|
| Initial logical SQLite pages (51 pages of 4,096 bytes) | 208,896 |
| Populated logical SQLite pages (281 pages) | 1,150,976 |
| Index pages before / after synthetic inserts | 86,016 / 122,880 |
| Populated main database file before checkpoint | 4,096 |
| WAL before checkpoint / shared-memory sidecar | 1,236,032 / 32,768 |
| Integrity-checked, self-contained backup | 1,150,976 |
| Encrypted backup / measured encryption overhead | 1,151,448 / 472 |
| Restored SQLite file | 1,150,976 |
| Main database after checkpoint / WAL after truncation | 1,150,976 / 0 |

The 942,080-byte logical increase reflects only this synthetic mix; it is not
a daily, monthly or annual forecast. Actual current database size, maximum
backup size, daily/monthly/annual growth, peak WAL, other account usage and
long-term retention costs are **UNKNOWN**. Images are represented by URLs
in the listings table, but other tables and text fields can grow differently.
SQLite page usage, indexes, free pages, transaction patterns and encryption
overhead all affect actual results. Monitor database, WAL, encrypted snapshot
and disk usage before setting any hard limit; never reject or discard a backup
just because an unvalidated forecast is exceeded.

For capacity planning only, start investigation when an encrypted snapshot
approaches **16 MiB**; this is an alert threshold, not a proven maximum or a
deletion rule. With at most 14 distinct retained snapshots plus one in
progress, that would mean approximately 240 MiB off-site. If all 15 plaintext
and encrypted copies were also retained locally, they would consume roughly
480 MiB. Adding illustrative allowances of 16 MiB for the database, 100 MiB
for WAL and 48 MiB for temporary files gives about 644 MiB on a nominal
1 GB disk (approximately 954 MiB). This is only a sizing scenario: failed
uploads, retries, unexpected files, growth or larger WALs can exceed it.
Restore scratch space and provider filesystem overhead must be assessed where
the restore actually runs. The current scheduler does not enforce these bounds.
With cleanup disabled and an illustrative 60 successful snapshots per month
at the measured synthetic sizes, encrypted off-site files grow by about 69 MB
per month (about 829 MB after 12 such months); the local plaintext and encrypted
files together grow by about 138 MB per month. This excludes the database, WAL,
receipts, retries, failed jobs, other files and growth. At this rate a 1 GB disk
can become unsafe well before a year; real usage may differ substantially.

Under [Cloudflare R2 Standard pricing](https://developers.cloudflare.com/r2/pricing/),
the first 10 GB-month, 1 million Class A and 10 million Class B operations are
account-wide monthly allowances. Beyond them the published rates are
$0.015/GB-month, $4.50/million Class A and $0.36/million Class B, with billing
unit rounding; direct R2 egress is free. If the allowances are available, the
illustrative 240 MiB storage and a small number of requests would cost $0.
If the Class A allowance is exhausted, even a small excess can incur a $4.50
billing unit before other charges. The current approved external-backup ceiling
is $2/month, including applicable R2 backup charges; no spending is authorized
by this guide. Review account-wide usage, actual
encrypted sizes, retention overhead, retries, taxes and applicable charges as
part of financial monitoring; an estimate alone must not prevent necessary
verification. Provider changes and spending still require separate owner
authorization; alerts are not hard caps.
For an initial manual review, flag account-wide usage at 8 GB-month, 800,000
Class A operations or 8 million Class B operations, and flag forecast external
backup charges at $1.50/month and review a $2/month forecast. These historical
illustrative warnings are not configured or provider-enforced caps; the
approved $2/month external-backup ceiling remains in force.
Choose monitoring and escalation with the owner. Round according to the
provider's current billing rules and include all account usage and taxes.
The owner must obtain a current account-wide usage and billing estimate without
sharing credentials: include daily peak GB-months, existing and forecast
Class A/B requests, failed/retried operations, other workloads, applicable
taxes and other metered services. Record the date, billing period, source,
uncertainty and forecast through the end of the month. Escalate when evidence
is missing or stale, when storage headroom is insufficient, or when the
forecast changes materially; do not assume the shared free tier remains
available. Provider-side limits and alerting have not been verified. This is
a manual procedure, not implemented cost monitoring or a spending cap.

For disk safety, start with a **proposed**, owner-approved warning when
available space falls below 300 MiB (314,572,800 bytes), and a critical
escalation below 200 MiB (209,715,200 bytes) on the proposed 1 GB disk.
Check at least every 15 minutes using an independent supervisor. The supplied
health check supports one threshold per invocation, not the two severity
levels or supervision; use separately supervised checks or a monitor that
distinguishes them. Its comparison is strictly less than the threshold.
Raise the warning threshold if measured database and WAL growth, simultaneous
plaintext and encrypted copies, restore scratch space, failed-job accumulation
and response time need more headroom. These values are starting points, not
verified safe capacity or hard limits. Alert on check failure, missed runs and
notification failure; the 16 MiB snapshot warning alone is insufficient. Verify the
filesystem for each backup destination separately if it differs from the
database filesystem. If headroom is inadequate, stop and escalate before the
disk fills; do not delete recovery points or assume a disk expansion is
approved. No threshold, supervisor, capacity ceiling or runbook response has
been configured on Render.

Monthly restoration should run on the owner's separate recovery machine,
with the private decryption identity held there rather than on the API host.
After separate authorization, schedule a monthly retrieval and isolated
restore there using the rehearsal command and a separately configured alert
adapter. Supply the selected object's key, snapshot time and checksums from
an independently protected inventory, not from an unverified mutable receipt.
Check the result, record the restored point and verify that an independent
monitor alerts on missed runs, timeout and failed alert delivery. Never copy
the private identity to Render. The schedule, protected inventory, actual
alert delivery, off-site retrieval and complete restore rehearsal remain
unconfigured or unverified. Do not delete the last verified good backup, and
do not enable cleanup until off-site integrity, independent recovery,
concurrency and failure handling have been verified and approved. Review
account-wide usage and cost monitoring separately; a budget estimate alone is
not a reason to block necessary verification or Gate 11.

- Before every release or schema change.
- At least daily; every few hours once real users are creating data.
- Keep 7 dailies, 4 weeklies and 3 monthlies, in at least one location outside
  the database volume's failure domain, encrypted, access-restricted and
  checksummed.
- Test a restore onto a separate instance at least monthly, and after any
  change to the backup process. Alert someone if a scheduled backup fails or
  the newest backup is older than the target interval.

## Limitations

- The scripts include an opt-in scheduler, snapshot write lock, offline
  application startup gate and adapter interfaces, but do not configure
  supervision, alerts, storage or retention. The gate requires every
  independent database user to be stopped and does not guarantee recovery
  access after shutdown. The scheduler requires an independent supervisor and
  monitoring for missed runs and hangs; SIGTERM waits for the current cycle.
  Encryption/decryption subprocesses are terminated after 120 seconds.
- `node scripts/export-sqlite.js --backup <file> --output <new-file> --recipient <age-public-key>`
  validates a self-contained backup and uses the `age`
  executable to encrypt it, reporting plaintext and ciphertext SHA-256 values.
  It publishes without overwriting and fails if encryption fails. The runtime
  image installs `age`; provision and verify it separately on any authorized
  operator machine. Keep the decryption identity
  outside the service and repository. No credentials or destination are built
  in. Copy the encrypted output through an approved transfer tool to approved
  storage, verify its checksum after transfer, and rehearse download, decryption,
  checksum and restore. Export success alone does not establish off-site storage.
- For provisioning, use a trusted, verified release or the operating system
  package manager for `age` and `age-keygen` from
  [the age project](https://github.com/FiloSottile/age), verify the installed
  version and rehearse encryption/decryption on synthetic data. Operator-machine
  provisioning is not performed or authorized by this document.
- `node scripts/prune-sqlite-backups.js --dir <directory> --source-name <sanitized-db-filename> --keep <count>`
  is a count-based dry run only. The legacy `--apply` option now fails
  for all backups, because the command cannot prove independent recoverability.
  Its output is not a 7/4/3 policy or permission to delete, and its dry run
  does not verify remote retention or coordinate a concurrent backup.
- A backup on the same volume does not protect against loss of that volume.
- SQLite offers no high availability; recovery means restoring the latest
  backup, so data since that backup is lost.
