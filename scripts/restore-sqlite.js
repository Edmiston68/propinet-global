#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { BackupError, verifyDatabase, sha256 } = require('./backup-sqlite');
const { acquireRecoveryGate } = require('../src/sqlite-instance-lock');

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

class RestoreError extends Error {}

const usage = `Usage: node scripts/restore-sqlite.js --backup <verified-backup> [--target <database>] [--sha256 <checksum>]

Defaults:
  --target    $DATABASE_PATH, otherwise data/propinet.db

The target must not already exist. Stop the API and preserve/move the current
database before using this command. The command never deletes or replaces a
database.`;

const parseArguments = argv => {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      options.help = true;
    } else if (argument === '--backup' || argument === '--target' || argument === '--sha256') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new RestoreError(`${argument} requires a value.`);
      options[argument === '--sha256' ? 'checksum' : argument.slice(2)] = value;
      index += 1;
    } else {
      throw new RestoreError(`Unknown argument: ${argument}`);
    }
  }
  return options;
};

const verifySqliteHeader = filePath => {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') throw new RestoreError('The backup database file does not exist.');
    throw new RestoreError(`The backup could not be inspected (${error.code || 'error'}).`);
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new RestoreError('The backup database must be a regular file, not a link.');
  }
  const descriptor = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(SQLITE_HEADER.length);
    if (fs.readSync(descriptor, header, 0, header.length, 0) !== header.length
      || !header.equals(SQLITE_HEADER)) {
      throw new RestoreError('The backup is not a valid SQLite database file.');
    }
  } finally {
    fs.closeSync(descriptor);
  }
};

const assertAbsent = (filePath, message) => {
  try {
    fs.lstatSync(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new RestoreError(message);
};

const restoreBackupUnlocked = async ({ backup, target, checksum }) => {
  const backupPath = path.resolve(backup);
  const targetPath = path.resolve(target);
  if (checksum !== undefined && !/^[a-fA-F0-9]{64}$/.test(checksum)) {
    throw new RestoreError('The expected SHA-256 must contain exactly 64 hexadecimal characters.');
  }
  verifySqliteHeader(backupPath);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    assertAbsent(`${backupPath}${suffix}`, 'The backup has SQLite sidecars; use a self-contained backup.');
  }
  try {
    verifyDatabase(backupPath);
  } catch (error) {
    if (error instanceof BackupError) throw new RestoreError(`Backup verification failed: ${error.message}`);
    throw error;
  }

  const targetDirectory = fs.realpathSync(path.dirname(targetPath));
  const unique = `${Date.now()}-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const partialPath = path.join(targetDirectory, `.propinet-sqlite-restore-${unique}.partial`);
  assertAbsent(targetPath, 'The target database already exists; preserve and move it before restoring.');
  for (const suffix of ['-wal', '-shm', '-journal', '.instance-lock']) {
    assertAbsent(`${targetPath}${suffix}`, 'The target has a SQLite sidecar or instance lock; stop all users and preserve the files before restoring.');
  }
  let ownsPartial = false;
  try {
    fs.closeSync(fs.openSync(partialPath, 'wx', 0o600));
    ownsPartial = true;
    fs.copyFileSync(backupPath, partialPath);
    verifyDatabase(partialPath);
    fs.chmodSync(partialPath, 0o600);
    const restoredChecksum = await sha256(partialPath);
    if (checksum && restoredChecksum !== checksum.toLowerCase()) {
      throw new RestoreError('The backup SHA-256 does not match the expected checksum.');
    }
    for (const suffix of ['-wal', '-shm', '-journal', '.instance-lock']) {
      assertAbsent(`${targetPath}${suffix}`, 'The target has a SQLite sidecar or instance lock; stop all users and preserve the files before restoring.');
    }
    fs.linkSync(partialPath, targetPath);
    return {
      path: targetPath,
      bytes: fs.statSync(targetPath).size,
      checksum: restoredChecksum
    };
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new RestoreError('The target database or restore partial file already exists; nothing was replaced.');
    }
    if (error instanceof RestoreError) throw error;
    throw new RestoreError(`Restore failed (${error.code || error.name || 'error'}).`);
  } finally {
    if (ownsPartial) {
      try {
        fs.unlinkSync(partialPath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw new RestoreError(`Could not remove restore partial file (${error.code}).`);
      }
    }
  }
};

const restoreBackup = async options => {
  const release = acquireRecoveryGate(options.target);
  try {
    return await restoreBackupUnlocked(options);
  } finally {
    release();
  }
};

const main = async () => {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log(usage);
    return;
  }
  if (!options.backup) throw new RestoreError('--backup is required.');
  const target = options.target
    || process.env.DATABASE_PATH
    || path.join(__dirname, '..', 'data', 'propinet.db');
  const result = await restoreBackup({ backup: options.backup, target, checksum: options.checksum });
  console.log('Backup restored and verified without replacing an existing target.');
  console.log(`File: ${result.path}`);
  console.log(`Size: ${result.bytes} bytes`);
  console.log(`SHA-256: ${result.checksum}`);
};

if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof RestoreError ? error.message : 'Restore failed unexpectedly.');
    process.exitCode = 1;
  });
}

module.exports = { RestoreError, restoreBackup };
