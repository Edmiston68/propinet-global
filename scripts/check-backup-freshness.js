#!/usr/bin/env node
const path = require('node:path');
const { checkStatus } = require('./sqlite-backup-status');
const { runAdapter } = require('./transfer-encrypted-backup');

const checkBackupFreshness = async ({ statusFile, maxAgeSeconds, maxSnapshotAgeSeconds, alertCommand, alert = runAdapter }) => {
  if (!path.isAbsolute(statusFile || '') || !path.isAbsolute(alertCommand || '')
    || !Number.isFinite(maxAgeSeconds) || maxAgeSeconds <= 0
    || !Number.isFinite(maxSnapshotAgeSeconds) || maxSnapshotAgeSeconds <= 0) {
    throw new Error('Absolute status and alert paths and positive status and snapshot age limits are required.');
  }
  try {
    const status = checkStatus({ file: statusFile, maxAgeSeconds, maxSnapshotAgeSeconds, requireTransfer: true });
    return { event: 'sqlite_backup_fresh', timestamp: status.timestamp, snapshotStartedAt: status.snapshotStartedAt, runningSince: status.runningSince };
  } catch (error) {
    const detail = error.code === 'ENOENT' ? 'MISSING' : error.code || 'INVALID_STATUS';
    try {
      await alert(alertCommand, ['sqlite_backup_status_unhealthy']);
    } catch (alertError) {
      throw new AggregateError([error, alertError], `Backup freshness ${detail}; alert delivery failed.`);
    }
    throw new Error(`Backup freshness ${detail}; alert adapter completed (delivery unverified).`);
  }
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const names = ['--status-file', '--max-age-seconds', '--max-snapshot-age-seconds', '--alert-command'];
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!names.includes(args[i]) || options[args[i]] || !args[i + 1] || args[i + 1].startsWith('--')) {
      console.error('Invalid or repeated freshness check option.');
      process.exit(1);
    }
    options[args[i]] = args[i + 1];
  }
  checkBackupFreshness({
    statusFile: options['--status-file'], maxAgeSeconds: Number(options['--max-age-seconds']),
    maxSnapshotAgeSeconds: Number(options['--max-snapshot-age-seconds']), alertCommand: options['--alert-command']
  }).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(JSON.stringify({ event: 'sqlite_backup_freshness_unhealthy', detail: error.message }));
    process.exitCode = 1;
  });
}

module.exports = { checkBackupFreshness };
