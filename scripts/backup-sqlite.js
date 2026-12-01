#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

class BackupError extends Error {}

const usage = `Usage: node scripts/backup-sqlite.js [--source <database>] [--dest-dir <directory>]

Defaults:
  --source    $DATABASE_PATH, otherwise data/propinet.db
  --dest-dir  $BACKUP_DIR, otherwise a "backups" directory beside the database

Creates a new timestamped, integrity-checked backup. Existing files are never overwritten.`;

const parseArguments = argv => {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      options.help = true;
    } else if (argument === '--source' || argument === '--dest-dir') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new BackupError(`${argument} requires a value.`);
      options[argument === '--source' ? 'source' : 'destDir'] = value;
      index += 1;
    } else {
      throw new BackupError(`Unknown argument: ${argument}`);
    }
  }
  return options;
};

const assertSqliteFile = filePath => {
  let descriptor;
  try {
    const stats = fs.statSync(filePath);
    if (!stats.isFile()) throw new BackupError('The source database path is not a regular file.');
    descriptor = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(SQLITE_HEADER.length);
    const bytesRead = fs.readSync(descriptor, header, 0, header.length, 0);
    if (bytesRead < header.length || !header.equals(SQLITE_HEADER)) {
      throw new BackupError('The source is not a valid SQLite database file.');
    }
  } catch (error) {
    if (error instanceof BackupError) throw error;
    if (error.code === 'ENOENT') throw new BackupError('The source database file does not exist.');
    throw new BackupError(`The source database could not be read (${error.code || 'error'}).`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
};

const timestamp = () => new Date().toISOString().replace(/[-:.]/g, '');

const verifyDatabase = filePath => {
  const database = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const integrity = database.pragma('integrity_check');
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      throw new BackupError('PRAGMA integrity_check reported problems.');
    }
    const violations = database.pragma('foreign_key_check');
    if (violations.length > 0) {
      throw new BackupError(`PRAGMA foreign_key_check reported ${violations.length} violation(s).`);
    }
  } finally {
    database.close();
  }
};

const removeIfExists = filePath => {
  try {
    fs.unlinkSync(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
};

const createBackup = async ({ source, destDir }) => {
  const sourcePath = path.resolve(source);
  const destinationDirectory = path.resolve(destDir);
  assertSqliteFile(sourcePath);

  fs.mkdirSync(destinationDirectory, { recursive: true, mode: 0o700 });
  const realSourceDirectory = fs.realpathSync(path.dirname(sourcePath));
  const realDestinationDirectory = fs.realpathSync(destinationDirectory);
  const sourceName = path.basename(sourcePath);
  const stem = sourceName.replace(/[^A-Za-z0-9._-]/g, '_');
  const unique = `${timestamp()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const finalPath = path.join(realDestinationDirectory, `${stem}.backup-${unique}.sqlite`);
  const partialPath = path.join(realDestinationDirectory, `.propinet-sqlite-backup-${unique}.partial`);
  if (
    realSourceDirectory === realDestinationDirectory
    && [finalPath, partialPath].some(candidate => path.basename(candidate) === sourceName)
  ) {
    throw new BackupError('Backup destination would collide with the source database.');
  }

  let source_db;
  try {
    // A read-only connection cannot modify the source; the backup API copies a consistent snapshot, including WAL content.
    source_db = new Database(sourcePath, { readonly: true, fileMustExist: true });
    await source_db.backup(partialPath);
    source_db.close();
    source_db = undefined;

    // Convert the copy to a single self-contained file so no -wal/-shm sidecars are needed to restore it.
    const copy = new Database(partialPath, { fileMustExist: true });
    try {
      copy.pragma('journal_mode = DELETE');
    } finally {
      copy.close();
    }
    verifyDatabase(partialPath);
    fs.chmodSync(partialPath, 0o600);
    // A hard link fails with EEXIST instead of replacing an existing backup.
    fs.linkSync(partialPath, finalPath);
  } catch (error) {
    if (error.code === 'EEXIST') throw new BackupError('A backup with that name already exists; nothing was overwritten.');
    if (error instanceof BackupError) throw error;
    throw new BackupError(`Backup failed (${error.code || error.name || 'error'}).`);
  } finally {
    if (source_db?.open) source_db.close();
    try {
      removeIfExists(partialPath);
      removeIfExists(`${partialPath}-wal`);
      removeIfExists(`${partialPath}-shm`);
      removeIfExists(`${partialPath}-journal`);
    } catch {
      // The partial file is hidden and never treated as a valid backup.
    }
  }

  return { path: finalPath, bytes: fs.statSync(finalPath).size };
};

const main = async () => {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log(usage);
    return;
  }
  const source = options.source
    || process.env.DATABASE_PATH
    || path.join(__dirname, '..', 'data', 'propinet.db');
  const destDir = options.destDir
    || process.env.BACKUP_DIR
    || path.join(path.dirname(path.resolve(source)), 'backups');
  const result = await createBackup({ source, destDir });
  console.log('Backup created and verified (integrity_check: ok, foreign_key_check: ok).');
  console.log(`File: ${result.path}`);
  console.log(`Size: ${result.bytes} bytes`);
};

if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof BackupError ? error.message : 'Backup failed unexpectedly.');
    process.exitCode = 1;
  });
}

module.exports = { BackupError, createBackup, verifyDatabase };
