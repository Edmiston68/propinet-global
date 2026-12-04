# Database Backup and Restore Guide (SQLite)

Applies to the interim single-instance SQLite deployment. Never run these
steps against a real database until you have rehearsed them on a throwaway
copy that contains dummy data.

## Files to know

| File | What it is | May be deleted? |
| --- | --- | --- |
| `propinet.db` | The database. | **Never** delete or overwrite it without a verified backup and a preserved copy. |
| `propinet.db-wal`, `propinet.db-shm` | SQLite WAL sidecars. They hold recent writes. | No. Remove only when restoring, and only with the database stopped and preserved. |
| `propinet.db.instance-lock` | One-process lock sidecar. Not data. | Only when stale (see below). |
| `backups/*.sqlite` | Backups made by the script. | Only under the retention policy. |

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

The job lock prevents overlapping instances and applied retention using the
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
is `auto`. Provision bucket-scoped credentials separately. Uploads use
conditional creation and downloads verify stored SHA-256 metadata; the job
also verifies downloaded ciphertext against its independently recorded digest.
No R2 account, destination, credentials, lifecycle or retention policy is
configured by this repository. Local tests use a mock; remote availability, access controls, retention,
failure domains and future retrieval remain unverified. A failed transfer can
leave a remote object; the local backup and encrypted copy are preserved.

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
adapter receives only `sqlite_backup_failed` and must independently notify an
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

The staging template opts in with `STAGING_BACKUP_ENABLED=true`. After the
application initializes SQLite, it starts the scheduler on the same mounted
data directory with a 12-hour interval, the R2 adapter, and persistent status.
It selects the bundled `scripts/backup-alert.js` adapter, which uses the
existing Resend configuration to notify the approved `BACKUP_ALERT_EMAIL`.
Set `BACKUP_AGE_RECIPIENT`, `BACKUP_ALERT_EMAIL`, and all five R2 variables
securely before startup. Other deployments can supply a different executable
absolute `BACKUP_ALERT_COMMAND`. On startup, `age` checks the public recipient
by encrypting empty input; no private key or provider access is needed. Missing or invalid
configuration fails application startup rather than silently disabling backup.
The service creates private `backups` and `encrypted-backups` directories next
to the database. Other deployments remain unchanged unless explicitly opted in.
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
exits nonzero; choose the maximum age to account for the configured interval
and worker deadline. Status writing fails rather than overwriting unrelated
existing files. Alert independently on `sqlite_backup_status_failed` and on
monitor or filesystem failure: an unwritable status file can retain an earlier
success until it expires. A recent status is not proof the scheduler remains
alive or that remote storage remains accessible. Status and alerts are not
configured or provider-tested.

For an independently scheduled health check, run
`node scripts/check-recovery-health.js --database <file> --status-file <file> --max-age-seconds <seconds> --max-snapshot-age-seconds <seconds> --min-free-bytes <bytes> --alert-command <absolute-path> --require-transfer`.
It checks SQLite integrity and foreign keys, available disk space and backup
status. It calls the trusted alert adapter with a fixed event name for each
failure and exits nonzero if a check or alert fails. It must itself be
supervised and monitored; it cannot report its own death or an application
restart. Configure a separate process/restart monitor, disk threshold, alert
destination and escalation path after authorization. Integrity checks on a live
database consume resources and must be scheduled appropriately. Local tests
use a synthetic alert adapter, not an actual notification service.

The optional `--max-snapshot-age-seconds` check uses the conservative recorded
start time of the snapshot, not completion time, to detect an older recovery
point. It cannot prove the remote copy remains available or measure actual
data loss. Measure RTO separately by timing a full, authorized recovery
rehearsal from incident declaration to verified service readiness. Compare both
measurements with owner-approved RPO/RTO targets; synthetic local timings are
not provider evidence.

For a limited local decryption-and-restore rehearsal, use
`node scripts/rehearse-encrypted-sqlite.js --encrypted <file> --identity <private-key-file> --target <absent-isolated-file> --encrypted-sha256 <hash> --backup-sha256 <hash> --snapshot-start-ms <recorded-epoch-ms> --max-snapshot-age-seconds <seconds> --max-restore-seconds <seconds>`.
Alternatively, replace `--encrypted <file>` with `--download-command <absolute-adapter-path> --object-key <recorded-key>` to include retrieval through the trusted transfer adapter. The download is checked against the recorded ciphertext checksum before decryption.
Add `--check-readiness` for synthetic data only: it starts the application on
loopback with disabled feature gates using a temporary copy of the restored
database, checks `/api/ready`, and shuts it down. Startup migrations modify
that copy, not the restored file. The report's duration includes this check
when selected, but does not measure a staging deployment or a full incident.
It verifies both checksums and SQLite integrity and reports the snapshot age
and elapsed local restore time. Exceeding either limit fails; a restored file
is retained for inspection. Use the `snapshotStartedAt` recorded with that
specific backup, protected against tampering. This timing excludes incident
response, production-mode startup and image selection and therefore
is not an end-to-end RTO or proof of a provider recovery point.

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
- Sign in with a test account, open the listings page and search once.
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
  is a dry run. Add `--apply` only after review and a verified off-volume copy;
  it deletes older matching script-generated backups, retaining at least two
  newest, and validates retained copies first. It is not a daily/weekly/monthly
  policy, does not verify remote retention, and does not protect against a
  concurrent backup or pruning process; serialize operations in a private
  directory. A deletion failure may leave partial pruning.
- A backup on the same volume does not protect against loss of that volume.
- SQLite offers no high availability; recovery means restoring the latest
  backup, so data since that backup is lost.
