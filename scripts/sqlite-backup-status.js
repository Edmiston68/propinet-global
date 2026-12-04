#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const recordStatus = (file, event, snapshotStartedAt) => {
  const target = path.resolve(file);
  const directory = fs.realpathSync(path.dirname(target));
  const temporary = path.join(directory, `.propinet-backup-status-${crypto.randomBytes(16).toString('hex')}.partial`);
  let owned = false;
  try {
    try {
      const current = fs.lstatSync(target);
      if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 || current.size > 4096) {
        throw new Error('Backup status target must be a regular file without links.');
      }
      if (JSON.parse(fs.readFileSync(target, 'utf8')).kind !== 'propinet-backup-status-v1') {
        throw new Error('Refusing to overwrite an unrelated file with backup status.');
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const fd = fs.openSync(temporary, 'wx', 0o600);
    owned = true;
    try {
      fs.writeFileSync(fd, JSON.stringify({ kind: 'propinet-backup-status-v1', event, timestamp: Date.now(), snapshotStartedAt }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, target);
    owned = false;
  } finally {
    if (owned) fs.unlinkSync(temporary);
  }
};

const checkStatus = ({ file, maxAgeSeconds, requireTransfer = false, maxSnapshotAgeSeconds }) => {
  if (!Number.isFinite(maxAgeSeconds) || maxAgeSeconds <= 0) throw new Error('Maximum age must be a positive number of seconds.');
  if (maxSnapshotAgeSeconds !== undefined && (!Number.isFinite(maxSnapshotAgeSeconds) || maxSnapshotAgeSeconds <= 0)) {
    throw new Error('Maximum snapshot age must be a positive number of seconds.');
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4096) {
    throw new Error('Backup status must be a small regular file without links.');
  }
  const status = JSON.parse(fs.readFileSync(file, 'utf8'));
  const allowed = requireTransfer ? ['sqlite_backup_transfer_verified'] : ['sqlite_backup_local_complete', 'sqlite_backup_transfer_verified'];
  const age = Date.now() - status.timestamp;
  if (status.kind !== 'propinet-backup-status-v1' || !allowed.includes(status.event) || !Number.isSafeInteger(status.timestamp) || age < 0 || age > maxAgeSeconds * 1000) {
    throw new Error('Backup status is incomplete, failed, stale, future-dated or lacks required transfer.');
  }
  if (maxSnapshotAgeSeconds !== undefined && (!Number.isSafeInteger(status.snapshotStartedAt)
    || status.snapshotStartedAt > status.timestamp || Date.now() - status.snapshotStartedAt > maxSnapshotAgeSeconds * 1000)) {
    throw new Error('Backup snapshot age is unknown, invalid or exceeds the requested limit.');
  }
  return status;
};

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const requireTransfer = args.includes('--require-transfer');
    const values = args.filter(arg => arg !== '--require-transfer');
    if (![4, 6].includes(values.length) || values[0] !== '--status-file' || values[2] !== '--max-age-seconds'
      || (values.length === 6 && values[4] !== '--max-snapshot-age-seconds')) {
      throw new Error('Usage: node scripts/sqlite-backup-status.js --status-file <file> --max-age-seconds <seconds> [--max-snapshot-age-seconds <seconds>] [--require-transfer]');
    }
    const status = checkStatus({ file: values[1], maxAgeSeconds: Number(values[3]), requireTransfer,
      maxSnapshotAgeSeconds: values.length === 6 ? Number(values[5]) : undefined });
    console.log(JSON.stringify(status));
  } catch (error) {
    console.error(`Backup status check failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { recordStatus, checkStatus };
