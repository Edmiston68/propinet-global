#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { acquireBackupJobLock, createBackup } = require('./backup-sqlite');
const { exportBackup } = require('./export-sqlite');
const { transferEncrypted } = require('./transfer-encrypted-backup');
const { writeReceipt } = require('./backup-retention');
const { assertBackupTransferApproved } = require('../src/backup-transfer-approval');

const runBackup = async ({
  source,
  destDir,
  exportDir,
  recipient,
  pauseWrites = false,
  transferCommand,
  environment = process.env
}) => {
  if (!source || !destDir || !exportDir || !recipient) {
    throw new Error('source, dest-dir, export-dir and recipient are required.');
  }
  if (typeof recipient !== 'string' || !recipient.startsWith('age1') || /\s/.test(recipient)) {
    throw new Error('An age public recipient is required.');
  }
  if (transferCommand) assertBackupTransferApproved(environment);
  const directory = fs.realpathSync(destDir);
  const outputDirectory = fs.realpathSync(exportDir);
  const release = acquireBackupJobLock(directory);
  try {
    const snapshotStartedAt = Date.now();
    const backup = await createBackup({ source, destDir: directory, pauseWrites });
    const output = path.join(outputDirectory, `${path.basename(backup.path)}.age`);
    const encrypted = await exportBackup({ backup: backup.path, destination: output, recipient });
    if (encrypted.sourceChecksum !== backup.checksum) {
      throw new Error('Backup changed between snapshot creation and encrypted export; inspect retained files.');
    }
    const transfer = transferCommand
      ? await transferEncrypted({ file: encrypted.path, command: transferCommand, expectedChecksum: encrypted.checksum, environment })
      : null;
    const receipt = writeReceipt({ backup, encrypted, transfer, snapshotStartedAt });
    return { backup, encrypted, transfer, snapshotStartedAt, receipt };
  } finally {
    release();
  }
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log('Usage: node scripts/run-sqlite-backup.js --source <database> --dest-dir <directory> --export-dir <directory> --recipient <age-public-key> [--pause-writes] [--transfer-command <absolute-path>]');
    return;
  }
  const values = {};
  for (let i = 0; i < args.length; i += 1) {
    const option = args[i];
    if (option === '--pause-writes' && !values[option]) {
      values[option] = true;
      continue;
    }
    if (!['--source', '--dest-dir', '--export-dir', '--recipient', '--transfer-command'].includes(option)
      || values[option] || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('Each backup job option must be supplied exactly once.');
    }
    values[option] = args[++i];
  }
  const result = await runBackup({
    source: values['--source'], destDir: values['--dest-dir'],
    exportDir: values['--export-dir'], recipient: values['--recipient'],
    pauseWrites: Boolean(values['--pause-writes']), transferCommand: values['--transfer-command']
  });
  console.log(JSON.stringify({ event: result.transfer ? 'sqlite_backup_transfer_verified' : 'sqlite_backup_local_complete', ...result }));
};

if (require.main === module) {
  main().catch(error => {
    console.error(JSON.stringify({ event: 'sqlite_backup_failed', error: error.message, code: error.code }));
    process.exitCode = 1;
  });
}

module.exports = { runBackup };
