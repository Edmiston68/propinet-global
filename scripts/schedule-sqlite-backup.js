#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { recordStatus } = require('./sqlite-backup-status');

const supervisedBackup = (options, timeoutMs) => new Promise((resolve, reject) => {
  const args = [
    path.join(__dirname, 'run-sqlite-backup.js'),
    '--source', options.source, '--dest-dir', options.destDir,
    '--export-dir', options.exportDir, '--recipient', options.recipient
  ];
  if (options.pauseWrites) args.push('--pause-writes');
  if (options.transferCommand) args.push('--transfer-command', options.transferCommand);
  const grouped = process.platform !== 'win32';
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: grouped });
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      if (grouped && child.pid) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') console.error(JSON.stringify({ event: 'sqlite_backup_termination_failed', error: error.code || error.name }));
    }
  }, timeoutMs);
  child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(0, 65536); });
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(0, 65536); });
  child.once('error', error => {
    clearTimeout(timer);
    reject(new Error(`Backup worker could not start (${error.code || error.name}).`));
  });
  child.once('close', (code, signal) => {
    clearTimeout(timer);
    if (timedOut) return reject(new Error('Backup worker timed out; inspect locks and retained files before retrying.'));
    let message;
    try {
      message = JSON.parse(code === 0 ? stdout : stderr);
    } catch {
      return reject(new Error(`Backup worker exited unexpectedly (${signal || `exit ${code}`}).`));
    }
    if (code !== 0 || !['sqlite_backup_local_complete', 'sqlite_backup_transfer_verified'].includes(message.event)) {
      const error = new Error(message.error || `Backup worker exited unexpectedly (${signal || `exit ${code}`}).`);
      if (message.code === 'TRANSIENT_TRANSFER') error.code = message.code;
      return reject(error);
    }
    resolve(message);
  });
});

const alertFailure = command => new Promise((resolve, reject) => {
  const child = spawn(command, ['sqlite_backup_failed'], { stdio: 'ignore', shell: false });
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

const runCycle = async (options, alertCommand, shouldStop = () => false, timeoutMs = 600000, statusFile) => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (statusFile) recordStatus(statusFile, 'sqlite_backup_running');
      const result = await supervisedBackup(options, timeoutMs);
      if (statusFile) recordStatus(statusFile, result.event, result.snapshotStartedAt);
      console.log(JSON.stringify(result));
      return true;
    } catch (error) {
      console.error(JSON.stringify({ event: 'sqlite_backup_failed', error: error.message }));
      if (statusFile) {
        try {
          recordStatus(statusFile, 'sqlite_backup_failed');
        } catch (statusError) {
          console.error(JSON.stringify({ event: 'sqlite_backup_status_failed', error: statusError.message }));
        }
      }
      if (alertCommand) {
        try {
          await alertFailure(alertCommand);
        } catch (alertError) {
          console.error(JSON.stringify({ event: 'sqlite_backup_alert_failed', error: alertError.message }));
        }
      }
      const reason = error.message === 'Backup failed (SQLITE_BUSY).' ? 'SQLITE_BUSY' : error.code;
      if (attempt || !['SQLITE_BUSY', 'TRANSIENT_TRANSFER'].includes(reason) || shouldStop()) return false;
      console.error(JSON.stringify({ event: 'sqlite_backup_retrying', reason, delaySeconds: 1 }));
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (shouldStop()) return false;
    }
  }
};

const startScheduler = ({ options, intervalSeconds, alertCommand, statusFile, onFatal }) => {
  if (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < 60 || intervalSeconds > 2147483) {
    throw new Error('Interval must be an integer between 60 and 2147483 seconds.');
  }
  let source;
  try {
    source = fs.realpathSync(options.source);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    source = path.join(fs.realpathSync(path.dirname(path.resolve(options.source))), path.basename(options.source));
  }
  const lock = `${source}.backup-scheduler-lock`;
  const contents = `${process.pid}:${crypto.randomUUID()}\n`;
  const fd = fs.openSync(lock, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, contents);
    fs.closeSync(fd);
  } catch (error) {
    try { fs.closeSync(fd); } catch (closeError) {
      if (closeError.code !== 'EBADF') throw new AggregateError([error, closeError], 'Scheduler lock cleanup failed.');
    }
    fs.unlinkSync(lock);
    throw error;
  }
  let stopping = false;
  let wake;
  let succeeded = true;
  const finished = (async () => {
    try {
      do {
        succeeded = await runCycle(options, alertCommand, () => stopping, 600000, statusFile);
        if (!stopping) {
          await new Promise(resolve => {
            const timer = setTimeout(resolve, intervalSeconds * 1000);
            wake = () => { clearTimeout(timer); resolve(); };
          });
          wake = undefined;
        }
      } while (!stopping);
    } finally {
      if (fs.readFileSync(lock, 'utf8') !== contents) throw new Error('Scheduler lock changed; inspect it before restart.');
      fs.unlinkSync(lock);
    }
    return succeeded;
  })();
  finished.catch(async error => {
    console.error(JSON.stringify({ event: 'sqlite_backup_scheduler_failed', error: error.code || error.name }));
    if (alertCommand) {
      try {
        await alertFailure(alertCommand);
      } catch (alertError) {
        console.error(JSON.stringify({ event: 'sqlite_backup_alert_failed', error: alertError.message }));
      }
    }
    if (onFatal) onFatal(error);
  });
  return {
    finished,
    stop() {
      stopping = true;
      if (wake) wake();
      return finished;
    }
  };
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log('Usage: node scripts/schedule-sqlite-backup.js --source <database> --dest-dir <directory> --export-dir <directory> --recipient <age-public-key> --interval-seconds <seconds> [--pause-writes] [--transfer-command <absolute-path>] [--alert-command <absolute-path>] [--status-file <absolute-path>]');
    return;
  }
  const values = {};
  const allowed = ['--source', '--dest-dir', '--export-dir', '--recipient', '--interval-seconds', '--transfer-command', '--alert-command', '--status-file'];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--pause-writes' && !values[arg]) {
      values[arg] = true;
    } else if (allowed.includes(arg) && !values[arg] && args[i + 1] && !args[i + 1].startsWith('--')) {
      values[arg] = args[++i];
    } else throw new Error('Each scheduler option must be supplied at most once.');
  }
  const interval = Number(values['--interval-seconds']);
  if (!Number.isSafeInteger(interval) || interval < 60 || interval > 2147483) {
    throw new Error('Interval must be an integer between 60 and 2147483 seconds.');
  }
  if (!values['--source'] || !values['--dest-dir'] || !values['--export-dir'] || !values['--recipient']) {
    throw new Error('Source, destinations and public recipient are required.');
  }
  for (const key of ['--transfer-command', '--alert-command', '--status-file']) {
    if (values[key] && !path.isAbsolute(values[key])) throw new Error(`${key} must be an absolute path.`);
  }
  const options = {
    source: values['--source'], destDir: values['--dest-dir'], exportDir: values['--export-dir'],
    recipient: values['--recipient'], pauseWrites: Boolean(values['--pause-writes']),
    transferCommand: values['--transfer-command']
  };
  const scheduler = startScheduler({ options, intervalSeconds: interval, alertCommand: values['--alert-command'], statusFile: values['--status-file'] });
  const stop = () => { scheduler.stop(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const succeeded = await scheduler.finished;
  if (!succeeded) process.exitCode = 1;
};

if (require.main === module) {
  main().catch(error => {
    console.error(JSON.stringify({ event: 'sqlite_backup_scheduler_failed', error: error.message }));
    process.exitCode = 1;
  });
}

module.exports = { runCycle, startScheduler };
