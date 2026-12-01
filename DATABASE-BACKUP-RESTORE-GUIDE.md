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
existing file, removes failed partial files, sets mode `0600`, and prints no
database contents. A non-zero exit code means no backup was created.

For destinations inside this repository, Git ignores generated backup names,
their sidecars, and the script's new and legacy timestamped partial-copy names,
including in custom destination directories. Inspect existing custom destinations
for older or manually renamed copies and sidecars before adding files. Ignore
rules do not protect files already tracked, files forcibly added to Git, renamed
copies, or copies outside this repository; keep backups outside repositories
where possible and review `git status` before staging.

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
can be missed. Example templates are still scanned when staged. Use independent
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
after every copy to another location.

## 3. Before any restore: protect the original

1. Stop the API so exactly zero processes use the database.
2. Make a fresh backup first if the database still opens
   (`node scripts/backup-sqlite.js`).
3. **Move, do not delete,** the current files into a dated folder, for example
   `mkdir preserved-YYYYMMDD && mv propinet.db propinet.db-wal propinet.db-shm preserved-YYYYMMDD/`
   (omit sidecars that do not exist). Keep this folder until the restore has
   been verified for at least the retention period.
4. Rehearse the whole procedure on a copy in a separate directory first.

## 4. Restore

1. Verify the chosen backup (section 2) and its checksum.
2. Stop the API and preserve the original database and sidecars. Ensure the
   target database path does not exist.
3. Restore without replacing an existing file:
   `node scripts/restore-sqlite.js --backup backups/<chosen>.sqlite --target /path/to/data/propinet.db`
4. The command verifies the source and restored copy, refuses overwrite,
   applies mode `0600`, and prints the resulting SHA-256 checksum.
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
  previous image, never by deleting the database.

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

- The script does not schedule itself, encrypt, or upload backups; do those
  with the host's scheduler and storage.
- A backup on the same volume does not protect against loss of that volume.
- SQLite offers no high availability; recovery means restoring the latest
  backup, so data since that backup is lost.
