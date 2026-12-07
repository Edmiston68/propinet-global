#!/usr/bin/env node
const { performance } = require('node:perf_hooks');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { restoreEncrypted } = require('./restore-encrypted-sqlite');
const { runAdapter } = require('./transfer-encrypted-backup');

const checkReadiness = async database => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-ready-rehearsal-'));
  let child;
  let closed;
  let startupTimer;
  let ready = false;
  try {
    const isolatedDatabase = path.join(directory, 'restored.db');
    fs.copyFileSync(database, isolatedDatabase, fs.constants.COPYFILE_EXCL);
    child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        TMPDIR: directory,
        NODE_ENV: 'development',
        PROPINET_LOCAL_DEVELOPMENT: 'true',
        HOST: '127.0.0.1',
        PORT: '0',
        DATABASE_PATH: isolatedDatabase,
        AUTHENTICATION_ENABLED: 'false',
        MARKETPLACE_ENABLED: 'false',
        ENQUIRIES_ENABLED: 'false',
        PAYMENTS_ENABLED: 'false'
      },
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const exited = new Promise(resolve => {
      child.once('error', error => resolve({ error }));
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
    const port = await Promise.race([
      new Promise((resolve, reject) => {
        let output = '';
        child.stdout.on('data', chunk => {
          output = (output + chunk.toString()).slice(-8192);
          const match = /Propinet Global API running on http:\/\/localhost:(\d+)/.exec(output);
          if (match) resolve(Number(match[1]));
        });
        exited.then(result => reject(new Error(`Rehearsal application exited before readiness (${result.error?.code || result.signal || `exit ${result.code}`}).`)));
      }),
      new Promise((_, reject) => {
        startupTimer = setTimeout(() => reject(new Error('Rehearsal application startup timed out.')), 15000);
      })
    ]);
    clearTimeout(startupTimer);
    const response = await fetch(`http://127.0.0.1:${port}/api/ready`, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    const body = await response.json();
    if (response.status !== 200 || body.ok !== true || body.status !== 'ready') {
      throw new Error('Rehearsal application did not report readiness.');
    }
    ready = true;
    return true;
  } finally {
    clearTimeout(startupTimer);
    let shutdownError;
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      const result = await closed;
      clearTimeout(timer);
      if (result.code !== 0) shutdownError = new Error('Rehearsal application did not shut down cleanly.');
    } else if (ready) {
      shutdownError = new Error('Rehearsal application exited unexpectedly.');
    }
    fs.rmSync(directory, { recursive: true, force: true });
    if (shutdownError) throw shutdownError;
  }
};

const rehearse = async ({ snapshotStartedAt, maxSnapshotAgeSeconds, maxRestoreSeconds, downloadCommand, objectKey, verifyReadiness = false, ...options }) => {
  const startedAt = Date.now();
  if (!Number.isSafeInteger(snapshotStartedAt) || snapshotStartedAt <= 0 || snapshotStartedAt > startedAt
    || !Number.isFinite(maxSnapshotAgeSeconds) || maxSnapshotAgeSeconds <= 0
    || !Number.isFinite(maxRestoreSeconds) || maxRestoreSeconds <= 0) {
    throw new Error('Valid snapshot start time and positive snapshot-age and restore-time limits are required.');
  }
  if (startedAt - snapshotStartedAt > maxSnapshotAgeSeconds * 1000) {
    throw new Error('Snapshot age exceeds the requested limit; no restore attempted.');
  }
  if ((downloadCommand || objectKey) && (options.encrypted || !path.isAbsolute(downloadCommand || '')
    || !/^propinet-[a-f0-9]{32}\.age$/.test(objectKey || ''))) {
    throw new Error('Use either a local encrypted file or an absolute download command and valid object key.');
  }
  const started = performance.now();
  let downloadDirectory;
  try {
    if (downloadCommand) {
      downloadDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-rehearsal-'));
      const encrypted = path.join(downloadDirectory, 'backup.age');
      await runAdapter(downloadCommand, ['download', objectKey, encrypted]);
      options.encrypted = encrypted;
    }
    const restored = await restoreEncrypted(options);
    const ready = verifyReadiness ? await checkReadiness(restored.path) : false;
    const restoreSeconds = (performance.now() - started) / 1000;
    const finishedAt = Date.now();
    if (finishedAt < startedAt) {
      throw new Error('Clock moved backwards during rehearsal; restored target was retained for inspection.');
    }
    const snapshotAgeSeconds = (finishedAt - snapshotStartedAt) / 1000;
    if (restoreSeconds > maxRestoreSeconds || snapshotAgeSeconds > maxSnapshotAgeSeconds) {
      throw new Error('Local restore or snapshot-age limit exceeded; restored target was retained for inspection.');
    }
    return { path: restored.path, checksum: restored.checksum, restoreSeconds, snapshotAgeSeconds, retrieved: Boolean(downloadCommand), readinessVerified: ready };
  } finally {
    if (downloadDirectory) {
      try {
        fs.unlinkSync(path.join(downloadDirectory, 'backup.age'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      fs.rmdirSync(downloadDirectory);
    }
  }
};

const rehearseWithAlert = async (options, alertCommand) => {
  if (!path.isAbsolute(alertCommand || '')) throw new Error('An absolute recovery alert command is required.');
  try {
    return await rehearse(options);
  } catch (error) {
    try {
      await runAdapter(alertCommand, ['sqlite_restore_rehearsal_failed']);
    } catch (alertError) {
      throw new AggregateError([error, alertError], `Restore rehearsal failed (${error.message}); recovery alert also failed (${alertError.message}).`);
    }
    throw error;
  }
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log('Usage: node scripts/rehearse-encrypted-sqlite.js (--encrypted <file> | --download-command <absolute-path> --object-key <key>) --identity <file> --target <absent-isolated-file> --encrypted-sha256 <hash> --backup-sha256 <hash> --snapshot-start-ms <epoch-ms> --max-snapshot-age-seconds <seconds> --max-restore-seconds <seconds> [--check-readiness] [--alert-command <absolute-path>]');
    return;
  }
  const values = {};
  const allowed = ['--encrypted', '--download-command', '--object-key', '--identity', '--target', '--encrypted-sha256', '--backup-sha256',
    '--snapshot-start-ms', '--max-snapshot-age-seconds', '--max-restore-seconds', '--alert-command'];
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--check-readiness' && !values['--check-readiness']) {
      values['--check-readiness'] = true;
      i -= 1;
      continue;
    }
    if (!allowed.includes(args[i]) || values[args[i]] || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('Each rehearsal option must be supplied exactly once.');
    }
    values[args[i]] = args[i + 1];
  }
  const options = {
    encrypted: values['--encrypted'], identity: values['--identity'], target: values['--target'],
    downloadCommand: values['--download-command'], objectKey: values['--object-key'],
    verifyReadiness: Boolean(values['--check-readiness']),
    encryptedChecksum: values['--encrypted-sha256'], backupChecksum: values['--backup-sha256'],
    snapshotStartedAt: Number(values['--snapshot-start-ms']),
    maxSnapshotAgeSeconds: Number(values['--max-snapshot-age-seconds']), maxRestoreSeconds: Number(values['--max-restore-seconds'])
  };
  const result = values['--alert-command']
    ? await rehearseWithAlert(options, values['--alert-command'])
    : await rehearse(options);
  console.log(JSON.stringify({ event: 'sqlite_local_rehearsal_passed', ...result }));
};

if (require.main === module) {
  main().catch(error => {
    console.error(JSON.stringify({ event: 'sqlite_local_rehearsal_failed', error: error.message }));
    process.exitCode = 1;
  });
}
module.exports = { rehearse, rehearseWithAlert };
