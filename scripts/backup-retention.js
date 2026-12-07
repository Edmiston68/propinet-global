#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { acquireBackupJobLock, sha256, verifyDatabase } = require('./backup-sqlite');
const { assertAgeHeader } = require('./export-sqlite');

const receiptPath = backup => `${backup}.receipt.json`;

const writeReceipt = ({ backup, encrypted, transfer, snapshotStartedAt }) => {
  if (!transfer) return null;
  const receipt = {
    version: 1,
    snapshotStartedAt,
    backup: path.basename(backup.path),
    backupChecksum: backup.checksum,
    encrypted: path.basename(encrypted.path),
    encryptedChecksum: encrypted.checksum,
    objectKey: transfer.key
  };
  const file = receiptPath(backup.path);
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(receipt));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return file;
};

const weekKey = time => {
  const date = new Date(time);
  const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const weekday = new Date(day).getUTCDay();
  return day - ((weekday + 6) % 7) * 86400000;
};

const selectRecoveryPoints = (records, now = Date.now()) => {
  const sorted = [...records].sort((a, b) => b.snapshotStartedAt - a.snapshotStartedAt
    || a.objectKey.localeCompare(b.objectKey));
  const selected = new Set();
  const dayKey = time => Math.floor(time / 86400000);
  const monthKey = time => {
    const date = new Date(time);
    return date.getUTCFullYear() * 12 + date.getUTCMonth();
  };
  const buckets = [
    { count: 7, key: dayKey, step: 1 },
    { count: 4, key: weekKey, step: 7 * 86400000 },
    { count: 3, key: monthKey, step: 1 }
  ];
  const available = [];
  for (const bucket of buckets) {
    const seen = new Set();
    for (const record of sorted) {
      const key = bucket.key(record.snapshotStartedAt);
      if (key > bucket.key(now) || key < bucket.key(now) - (bucket.count - 1) * bucket.step) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      selected.add(record.objectKey);
    }
    if (sorted.length) selected.add(sorted[0].objectKey);
    available.push(seen.size);
  }
  return { retained: sorted.filter(record => selected.has(record.objectKey)),
    candidates: sorted.filter(record => !selected.has(record.objectKey)),
    available: { daily: available[0], weekly: available[1], monthly: available[2] } };
};

const regularFile = file => {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error('Retention inputs must be regular files without links.');
  }
  return stat;
};

const planRetentionUnlocked = async (backupDir, encryptedDir, now) => {
  const names = fs.readdirSync(backupDir);
  const receipts = names.filter(name => name.endsWith('.receipt.json'));
  for (const name of names) {
    if (/\.backup-.*\.sqlite$/.test(name) && !names.includes(`${name}.receipt.json`)) {
      throw new Error('Backup without a verified-transfer receipt; retention planning is blocked.');
    }
  }
  for (const directory of new Set([backupDir, encryptedDir])) {
    if (fs.readdirSync(directory).some(name => /^\.propinet-.*\.partial(?:-wal|-shm|-journal)?$/.test(name))) {
      throw new Error('Interrupted backup partial found; retention planning is blocked.');
    }
  }
  if (!receipts.length) throw new Error('No verified-transfer receipts are available.');
  const records = [];
  const keys = new Set();
  let verifiedLocalBytes = 0;
  for (const name of receipts) {
    const receiptFile = path.join(backupDir, name);
    const receiptSize = regularFile(receiptFile).size;
    if (receiptSize > 4096) throw new Error('Backup receipt is too large.');
    const record = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    if (record.version !== 1 || !Number.isSafeInteger(record.snapshotStartedAt)
      || record.snapshotStartedAt <= 0 || record.snapshotStartedAt > now
      || !/^[a-zA-Z0-9._-]+\.sqlite$/.test(record.backup || '')
      || name !== `${record.backup}.receipt.json`
      || record.encrypted !== `${record.backup}.age`
      || !/^[a-f0-9]{64}$/.test(record.backupChecksum || '')
      || !/^[a-f0-9]{64}$/.test(record.encryptedChecksum || '')
      || !/^propinet-[a-f0-9]{32}\.age$/.test(record.objectKey || '')
      || keys.has(record.objectKey)) {
      throw new Error('Invalid, future-dated or duplicate backup receipt.');
    }
    keys.add(record.objectKey);
    const backup = path.join(backupDir, record.backup);
    const encrypted = path.join(encryptedDir, record.encrypted);
    const backupSize = regularFile(backup).size;
    const encryptedSize = regularFile(encrypted).size;
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try {
        fs.lstatSync(`${backup}${suffix}`);
        throw new Error('Backup has SQLite sidecars; retention planning is blocked.');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    verifyDatabase(backup);
    assertAgeHeader(encrypted);
    if (await sha256(backup) !== record.backupChecksum
      || await sha256(encrypted) !== record.encryptedChecksum) {
      throw new Error('Backup checksum verification failed; no retention decision is safe.');
    }
    verifiedLocalBytes += receiptSize + backupSize + encryptedSize;
    if (!Number.isSafeInteger(verifiedLocalBytes)) throw new Error('Backup size exceeds supported range.');
    records.push(record);
  }
  return { ...selectRecoveryPoints(records, now), verifiedLocalBytes, deletionEnabled: false, recoveryVerified: false };
};

const planRetention = async ({ backupDirectory, encryptedDirectory, now = Date.now() }) => {
  const backupDir = fs.realpathSync(backupDirectory);
  const encryptedDir = fs.realpathSync(encryptedDirectory);
  const release = acquireBackupJobLock(backupDir);
  try {
    return await planRetentionUnlocked(backupDir, encryptedDir, now);
  } finally {
    release();
  }
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--backup-dir' || args[2] !== '--encrypted-dir') {
    console.error('Usage: node scripts/backup-retention.js --backup-dir <dir> --encrypted-dir <dir>');
    process.exitCode = 1;
  } else {
    planRetention({ backupDirectory: args[1], encryptedDirectory: args[3] })
      .then(result => console.log(JSON.stringify(result)))
      .catch(error => {
        console.error(`Retention plan failed: ${error.message}`);
        process.exitCode = 1;
      });
  }
}

module.exports = { writeReceipt, selectRecoveryPoints, planRetention };
