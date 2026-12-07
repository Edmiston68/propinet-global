#!/usr/bin/env node
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { selectRecoveryPoints } = require('./backup-retention');
const { restoreEncrypted } = require('./restore-encrypted-sqlite');
const { runAdapter } = require('./transfer-encrypted-backup');

const verifyRemoteRetention = async ({ inventory, identity, downloadCommand, maxInventoryAgeSeconds }) => {
  if (!inventory || !identity || !path.isAbsolute(downloadCommand || '')
    || !Number.isSafeInteger(maxInventoryAgeSeconds) || maxInventoryAgeSeconds <= 0) {
    throw new Error('Inventory, identity, absolute download command and positive inventory age are required.');
  }
  const stat = fs.lstatSync(inventory);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1048576
    || (stat.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw new Error('Inventory must be a private, owned regular file without links and at most 1 MiB.');
  }
  const contents = fs.readFileSync(inventory);
  const digest = crypto.createHash('sha256').update(contents).digest('hex');
  const data = JSON.parse(contents.toString('utf8'));
  const started = Date.now();
  if (data.version !== 1 || !Number.isSafeInteger(data.generatedAt) || data.generatedAt <= 0
    || data.generatedAt > started || started - data.generatedAt > maxInventoryAgeSeconds * 1000
    || !Array.isArray(data.records) || data.records.length > 5000) {
    throw new Error('Inventory is invalid, future-dated, stale or too large.');
  }
  const keys = new Set();
  for (const record of data.records) {
    if (!record || !Number.isSafeInteger(record.snapshotStartedAt) || record.snapshotStartedAt <= 0
      || record.snapshotStartedAt > data.generatedAt
      || !/^propinet-[a-f0-9]{32}\.age$/.test(record.objectKey || '')
      || !/^[a-f0-9]{64}$/.test(record.encryptedChecksum || '')
      || !/^[a-f0-9]{64}$/.test(record.backupChecksum || '') || keys.has(record.objectKey)) {
      throw new Error('Inventory contains an invalid or duplicate recovery point.');
    }
    keys.add(record.objectKey);
  }
  const plan = selectRecoveryPoints(data.records, started);
  const { daily, weekly, monthly } = plan.available;
  if (daily !== 7 || weekly !== 4 || monthly !== 3) {
    throw new Error(`Retention incomplete: daily ${daily}/7, weekly ${weekly}/4, monthly ${monthly}/3.`);
  }
  for (const record of plan.retained) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-retention-recovery-'));
    const encrypted = path.join(directory, 'download.age');
    const target = path.join(directory, 'restored.sqlite');
    try {
      await runAdapter(downloadCommand, ['download', record.objectKey, encrypted]);
      await restoreEncrypted({ encrypted, identity, target, encryptedChecksum: record.encryptedChecksum,
        backupChecksum: record.backupChecksum });
    } finally {
      for (const file of [encrypted, target]) {
        try { fs.unlinkSync(file); } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      fs.rmdirSync(directory);
    }
  }
  const finished = Date.now();
  if (finished < started) {
    throw new Error('Clock moved backwards during verification; repeat with a reliable clock.');
  }
  if (finished < data.generatedAt || finished - data.generatedAt > maxInventoryAgeSeconds * 1000
    || crypto.createHash('sha256').update(fs.readFileSync(inventory)).digest('hex') !== digest) {
    throw new Error('Inventory became stale or changed during verification.');
  }
  const finalPlan = selectRecoveryPoints(data.records, finished);
  if (finalPlan.available.daily !== 7 || finalPlan.available.weekly !== 4 || finalPlan.available.monthly !== 3
    || finalPlan.retained.some(record => !plan.retained.includes(record))) {
    throw new Error('Retention periods changed during verification; repeat with current inventory.');
  }
  return { event: 'sqlite_remote_retention_rehearsed', verifiedAt: finished,
    inventorySha256: digest, available: finalPlan.available, restoredCount: plan.retained.length,
    verifiedPoints: plan.retained.map(({ objectKey, snapshotStartedAt, backupChecksum, encryptedChecksum }) =>
      ({ objectKey, snapshotStartedAt, backupChecksum, encryptedChecksum })),
    deletionEnabled: false };
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 10 || args[0] !== '--inventory' || args[2] !== '--identity'
    || args[4] !== '--download-command' || args[6] !== '--max-inventory-age-seconds'
    || args[8] !== '--alert-command' || !path.isAbsolute(args[9])) {
    console.error('Usage: node scripts/verify-remote-retention.js --inventory <file> --identity <file> --download-command <absolute-path> --max-inventory-age-seconds <seconds> --alert-command <absolute-path>');
    process.exitCode = 1;
  } else {
    verifyRemoteRetention({ inventory: args[1], identity: args[3], downloadCommand: args[5],
      maxInventoryAgeSeconds: Number(args[7]) })
      .then(result => console.log(JSON.stringify(result)))
      .catch(async error => {
        console.error(JSON.stringify({ event: 'sqlite_retention_check_failed', error: error.message }));
        try {
          await runAdapter(args[9], ['sqlite_retention_check_failed']);
        } catch (alertError) {
          console.error(JSON.stringify({ event: 'sqlite_recovery_alert_failed', error: alertError.message }));
        }
        process.exitCode = 1;
      });
  }
}

module.exports = { verifyRemoteRetention };
