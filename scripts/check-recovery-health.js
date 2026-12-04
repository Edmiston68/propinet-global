#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { verifyDatabase } = require('./backup-sqlite');
const { checkStatus } = require('./sqlite-backup-status');

const alert = (command, event) => new Promise((resolve, reject) => {
  const child = spawn(command, [event], { shell: false, stdio: 'ignore' });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
  child.once('error', error => {
    clearTimeout(timer);
    reject(new Error(`Alert adapter could not start (${error.code || error.name}).`));
  });
  child.once('close', (code, signal) => {
    clearTimeout(timer);
    if (code !== 0) reject(new Error(`Alert adapter failed (${signal || `exit ${code}`}).`));
    else resolve();
  });
});

const checkRecoveryHealth = async ({ database, statusFile, maxAgeSeconds, maxSnapshotAgeSeconds, minFreeBytes, alertCommand, requireTransfer = false }) => {
  if (!database || !statusFile || !path.isAbsolute(alertCommand || '')
    || !Number.isSafeInteger(minFreeBytes) || minFreeBytes < 0
    || !Number.isFinite(maxAgeSeconds) || maxAgeSeconds <= 0) {
    throw new Error('Database, status file, positive maximum age, nonnegative free-byte threshold and absolute alert command are required.');
  }
  const failures = [];
  try {
    verifyDatabase(database);
  } catch (error) {
    failures.push({ event: 'sqlite_database_check_failed', detail: error.code || error.name });
  }
  try {
    const disk = fs.statfsSync(path.dirname(path.resolve(database)), { bigint: true });
    if (disk.bavail * disk.bsize < BigInt(minFreeBytes)) failures.push({ event: 'sqlite_disk_space_low', detail: 'available space below threshold' });
  } catch (error) {
    failures.push({ event: 'sqlite_disk_check_failed', detail: error.code || error.name });
  }
  try {
    checkStatus({ file: statusFile, maxAgeSeconds, maxSnapshotAgeSeconds, requireTransfer });
  } catch (error) {
    failures.push({ event: 'sqlite_backup_status_unhealthy', detail: error.code || error.name });
  }
  const alertFailures = [];
  for (const failure of failures) {
    try {
      await alert(alertCommand, failure.event);
    } catch (error) {
      alertFailures.push({ event: 'sqlite_recovery_alert_failed', detail: error.message });
    }
  }
  return { failures, alertFailures };
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log('Usage: node scripts/check-recovery-health.js --database <file> --status-file <file> --max-age-seconds <seconds> --min-free-bytes <bytes> --alert-command <absolute-path> [--max-snapshot-age-seconds <seconds>] [--require-transfer]');
    return;
  }
  const options = {};
  const allowed = ['--database', '--status-file', '--max-age-seconds', '--max-snapshot-age-seconds', '--min-free-bytes', '--alert-command'];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--require-transfer' && !options[args[i]]) options[args[i]] = true;
    else if (allowed.includes(args[i]) && !options[args[i]] && args[i + 1] && !args[i + 1].startsWith('--')) options[args[i]] = args[++i];
    else throw new Error('Invalid or repeated health check option.');
  }
  if (!/^\d+$/.test(options['--min-free-bytes'] || '')) throw new Error('Free-byte threshold must be a nonnegative integer.');
  const result = await checkRecoveryHealth({
    database: options['--database'], statusFile: options['--status-file'],
    maxAgeSeconds: Number(options['--max-age-seconds']),
    maxSnapshotAgeSeconds: options['--max-snapshot-age-seconds'] === undefined ? undefined : Number(options['--max-snapshot-age-seconds']),
    minFreeBytes: Number(options['--min-free-bytes']),
    alertCommand: options['--alert-command'], requireTransfer: Boolean(options['--require-transfer'])
  });
  for (const item of [...result.failures, ...result.alertFailures]) console.error(JSON.stringify(item));
  if (result.failures.length || result.alertFailures.length) process.exitCode = 1;
  else console.log(JSON.stringify({ event: 'sqlite_recovery_checks_passed' }));
};

if (require.main === module) {
  main().catch(error => {
    console.error(JSON.stringify({ event: 'sqlite_recovery_check_failed', detail: error.message }));
    process.exitCode = 1;
  });
}
module.exports = { checkRecoveryHealth };
