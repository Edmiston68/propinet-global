#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const reminderMs = 24 * 60 * 60 * 1000;
const staleLockMs = 5 * 60 * 1000;
const events = new Set([
  'sqlite_backup_failed',
  'sqlite_database_check_failed',
  'sqlite_disk_space_low',
  'sqlite_disk_check_failed',
  'sqlite_backup_status_unhealthy',
  'sqlite_backup_size_high',
  'sqlite_retention_incomplete',
  'sqlite_retention_check_failed',
  'sqlite_retention_recovery_unverified',
  'sqlite_restore_rehearsal_failed'
]);

const validateAlert = (event, email) => {
  const recipient = String(email || '').trim();
  if (!events.has(event)) throw new Error('Unsupported recovery alert event.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new Error('A valid recovery alert email is required.');
  }
  return recipient;
};

const sendBackupAlert = async (event, email, send) => {
  const recipient = validateAlert(event, email);
  const deliver = send || require('../src/notifications').sendUserEmailNotification;
  const result = await deliver({
    email: recipient,
    subject: 'PROPINET staging recovery alert',
    text: `Staging recovery monitoring reported ${event}. Investigate the staging service and backup status.`,
    sensitive: true
  });
  if (result.status !== 'sent') throw new Error('Recovery alert delivery failed or is not configured.');
};

const processStartTicks = pid => {
  if (process.platform !== 'linux') return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const commandEnd = stat.lastIndexOf(')');
    const fields = stat.slice(commandEnd + 2).split(' ');
    const startTime = fields[19];
    return /^\d+$/.test(startTime) ? startTime : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
};

const processExists = pid => {
  if (process.platform === 'linux') return processStartTicks(pid) !== null;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
};

const acquireAlertLock = (lock, directory, currentTime) => {
  const ownerStartTicks = processStartTicks(process.pid);
  const create = () => {
    const fd = fs.openSync(lock, 'wx', 0o600);
    const record = {
      pid: process.pid,
      startedAt: currentTime,
      processStartTicks: ownerStartTicks,
      nonce: crypto.randomBytes(16).toString('hex')
    };
    fs.writeFileSync(fd, JSON.stringify(record));
    fs.fsyncSync(fd);
    return { fd, record };
  };
  try {
    return create();
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const stat = fs.lstatSync(lock);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1
    || stat.size > 4096 || (stat.mode & 0o077) !== 0
    || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw new Error('Invalid backup alert lock.');
  }
  const record = JSON.parse(fs.readFileSync(lock, 'utf8'));
  const runningStartTicks = processStartTicks(record.pid);
  if (!Number.isSafeInteger(record.pid) || record.pid <= 0
    || !Number.isSafeInteger(record.startedAt) || record.startedAt <= 0
    || record.startedAt > currentTime || currentTime - record.startedAt <= staleLockMs
    || (process.platform === 'linux'
      ? runningStartTicks !== null
        && (typeof record.processStartTicks !== 'string'
          || runningStartTicks === record.processStartTicks)
      : processExists(record.pid))) {
    throw new Error(`Backup alert lock is active (EEXIST).`);
  }
  const latest = fs.lstatSync(lock);
  if (latest.dev !== stat.dev || latest.ino !== stat.ino) {
    throw new Error('Backup alert lock changed while checking it.');
  }
  const quarantine = `${lock}.stale-${crypto.randomBytes(16).toString('hex')}`;
  try {
    fs.renameSync(lock, quarantine);
  } catch (renameError) {
    if (renameError.code === 'ENOENT') throw new Error('Backup alert lock changed; retry the alert.');
    throw renameError;
  }
  try {
    return create();
  } finally {
    fs.unlinkSync(quarantine);
  }
};

const sendDeduplicatedBackupAlert = async (event, email, stateDir, send, now = Date.now) => {
  const recipient = validateAlert(event, email);
  const recipientHash = crypto.createHash('sha256').update(recipient.toLowerCase()).digest('hex');
  if (!path.isAbsolute(stateDir || '')) throw new Error('An absolute backup alert state directory is required.');
  const directory = fs.realpathSync(stateDir);
  const stat = fs.lstatSync(stateDir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0
    || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
    throw new Error('Backup alert state directory must be private and owned by the current user.');
  }
  const state = path.join(directory, `.alert-${event}.json`);
  const lock = `${state}.lock`;
  const lease = acquireAlertLock(lock, directory, now());
  try {
    let lastSent;
    try {
      const current = fs.lstatSync(state);
      if (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1 || current.size > 4096
        || (current.mode & 0o077) !== 0
        || (typeof process.getuid === 'function' && current.uid !== process.getuid())) {
        throw new Error('Invalid backup alert state file.');
      }
      const record = JSON.parse(fs.readFileSync(state, 'utf8'));
      if (record.event !== event || !Number.isSafeInteger(record.sentAt) || record.sentAt <= 0
        || record.sentAt > now()) throw new Error('Invalid backup alert state timestamp.');
      if (record.recipientHash === recipientHash) lastSent = record.sentAt;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (lastSent && now() - lastSent < reminderMs) return 'suppressed';
    await sendBackupAlert(event, email, send);
    const temporary = path.join(directory, `.alert-${crypto.randomBytes(16).toString('hex')}.partial`);
    const out = fs.openSync(temporary, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(out, JSON.stringify({ event, recipientHash, sentAt: now() }));
        fs.fsyncSync(out);
      } finally {
        fs.closeSync(out);
      }
      fs.renameSync(temporary, state);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
    return 'sent';
  } finally {
    fs.closeSync(lease.fd);
    const current = fs.lstatSync(lock);
    const record = JSON.parse(fs.readFileSync(lock, 'utf8'));
    if (!current.isSymbolicLink() && record.pid === lease.record.pid
      && record.startedAt === lease.record.startedAt && record.nonce === lease.record.nonce) {
      fs.unlinkSync(lock);
    }
  }
};

if (require.main === module) {
  if (process.argv.length !== 3) {
    console.error('Expected one recovery alert event.');
    process.exitCode = 1;
  } else {
    sendDeduplicatedBackupAlert(process.argv[2], process.env.BACKUP_ALERT_EMAIL, process.env.BACKUP_ALERT_STATE_DIR)
      .then(result => console.log(JSON.stringify({ event: 'sqlite_recovery_alert', outcome: result, alert: process.argv[2] })))
      .catch(error => {
        console.error(`Recovery alert failed: ${error.message}`);
        process.exitCode = 1;
      });
  }
}

module.exports = { acquireAlertLock, sendBackupAlert, sendDeduplicatedBackupAlert };
