#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const statusError = (code, message) => Object.assign(new Error(message), { code });

const recordStatus = (file, event, snapshotStartedAt) => {
  const target = path.resolve(file);
  const directory = fs.realpathSync(path.dirname(target));
  const temporary = path.join(directory, `.propinet-backup-status-${crypto.randomBytes(16).toString('hex')}.partial`);
  let owned = false;
  let previous;
  try {
    try {
      const current = fs.lstatSync(target);
      if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 || current.size > 4096) {
        throw new Error('Backup status target must be a regular file without links.');
      }
      previous = JSON.parse(fs.readFileSync(target, 'utf8'));
      if (previous.kind !== 'propinet-backup-status-v1') {
        throw new Error('Refusing to overwrite an unrelated file with backup status.');
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const fd = fs.openSync(temporary, 'wx', 0o600);
    owned = true;
    try {
      const lastSuccess = event === 'sqlite_backup_running'
        && ['sqlite_backup_local_complete', 'sqlite_backup_transfer_verified'].includes(previous?.event)
        ? { event: previous.event, timestamp: previous.timestamp, snapshotStartedAt: previous.snapshotStartedAt }
        : undefined;
      fs.writeFileSync(fd, JSON.stringify({ kind: 'propinet-backup-status-v1', event, timestamp: Date.now(), snapshotStartedAt, lastSuccess }));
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
  let status = JSON.parse(fs.readFileSync(file, 'utf8'));
  const allowed = requireTransfer ? ['sqlite_backup_transfer_verified'] : ['sqlite_backup_local_complete', 'sqlite_backup_transfer_verified'];
  const age = Date.now() - status.timestamp;
  const message = 'Backup status is incomplete, failed, stale, future-dated or lacks required transfer.';
  if (status.kind !== 'propinet-backup-status-v1' || !Number.isSafeInteger(status.timestamp)
    || status.timestamp <= 0 || age < 0) throw statusError('INVALID_STATUS', message);
  if (age > maxAgeSeconds * 1000) throw statusError('OVERDUE', message);
  if (status.event === 'sqlite_backup_running') {
    if (age > 660000) throw statusError('OVERDUE', message);
    if (!status.lastSuccess) throw statusError('RUNNING', message);
    const runningSince = status.timestamp;
    status = { kind: status.kind, ...status.lastSuccess, runningSince };
    if (!Number.isSafeInteger(status.timestamp) || status.timestamp <= 0 || status.timestamp > runningSince
      || Date.now() - status.timestamp > maxAgeSeconds * 1000) throw statusError('OVERDUE', message);
  }
  if (['sqlite_backup_failed', 'sqlite_backup_alert_failed'].includes(status.event)) throw statusError('FAILED', message);
  if (!allowed.includes(status.event)) throw statusError('INCOMPLETE', message);
  if (maxSnapshotAgeSeconds !== undefined && (!Number.isSafeInteger(status.snapshotStartedAt) || status.snapshotStartedAt <= 0
    || status.snapshotStartedAt > status.timestamp || Date.now() - status.snapshotStartedAt > maxSnapshotAgeSeconds * 1000)) {
    throw statusError('SNAPSHOT_OVERDUE_OR_INVALID', 'Backup snapshot age is unknown, invalid or exceeds the requested limit.');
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
