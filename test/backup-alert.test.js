const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { acquireAlertLock, sendBackupAlert, sendDeduplicatedBackupAlert } = require('../scripts/backup-alert');
const { checkBackupFreshness } = require('../scripts/check-backup-freshness');

test('independent freshness check alerts on missing, stale and failed backups', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-freshness-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const statusFile = path.join(directory, 'status.json');
  const calls = [];
  const options = { statusFile, maxAgeSeconds: 60, maxSnapshotAgeSeconds: 60,
    alertCommand: '/synthetic-alert', alert: async (...args) => { calls.push(args); } };
  await assert.rejects(checkBackupFreshness(options), /MISSING/);
  for (const [event, timestamp, expected] of [
    ['sqlite_backup_transfer_verified', Date.now() - 120000, /OVERDUE/],
    ['sqlite_backup_failed', Date.now(), /FAILED/],
    ['sqlite_backup_local_complete', Date.now(), /INCOMPLETE/]
  ]) {
    fs.writeFileSync(statusFile, JSON.stringify({ kind: 'propinet-backup-status-v1', event,
      timestamp, snapshotStartedAt: timestamp }));
    await assert.rejects(checkBackupFreshness(options), expected);
  }
  const now = Date.now();
  fs.writeFileSync(statusFile, JSON.stringify({ kind: 'propinet-backup-status-v1',
    event: 'sqlite_backup_transfer_verified', timestamp: now, snapshotStartedAt: now }));
  assert.equal((await checkBackupFreshness(options)).event, 'sqlite_backup_fresh');
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0], ['/synthetic-alert', ['sqlite_backup_status_unhealthy']]);
});

test('recovery alerts send only supported events to the configured recipient', async () => {
  const calls = [];
  await sendBackupAlert('sqlite_disk_space_low', 'operator@example.test', async options => {
    calls.push(options);
    return { status: 'sent' };
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].email, 'operator@example.test');
  assert.match(calls[0].text, /sqlite_disk_space_low/);
  assert.equal(calls[0].sensitive, true);
  await sendBackupAlert('sqlite_restore_rehearsal_failed', 'operator@example.test', async options => {
    calls.push(options);
    return { status: 'sent' };
  });
  assert.match(calls[1].text, /sqlite_restore_rehearsal_failed/);
  await sendBackupAlert('sqlite_backup_size_high', 'operator@example.test', async options => {
    calls.push(options);
    return { status: 'sent' };
  });
  assert.match(calls[2].text, /sqlite_backup_size_high/);
  for (const event of ['sqlite_retention_incomplete', 'sqlite_retention_check_failed', 'sqlite_retention_recovery_unverified']) {
    await sendBackupAlert(event, 'operator@example.test', async options => {
      assert.match(options.text, new RegExp(event));
      return { status: 'sent' };
    });
  }
  await assert.rejects(sendBackupAlert('unexpected', 'operator@example.test'), /Unsupported/);
  await assert.rejects(sendBackupAlert('sqlite_backup_failed', ''), /valid recovery alert email/);
  await assert.rejects(sendBackupAlert('sqlite_backup_failed', 'operator@example.test',
    async () => ({ status: 'failed' })), /delivery failed/);
});

test('recovery alert command fails if the recipient is missing', () => {
  const result = spawnSync(path.join(__dirname, '..', 'scripts', 'backup-alert.js'), ['sqlite_backup_failed'], {
    env: { PATH: process.env.PATH, NODE_ENV: 'development', PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1' },
    encoding: 'utf8'
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /valid recovery alert email/);
});

test('alerts deduplicate successful deliveries per event and retry failed deliveries', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-alert-state-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    let time = 1700000000000;
    let calls = 0;
    let fail = true;
    const send = async () => { calls += 1; return { status: fail ? 'failed' : 'sent' }; };
    const alert = event => sendDeduplicatedBackupAlert(event, 'operator@example.test', directory, send, () => time);
    await assert.rejects(alert('sqlite_backup_failed'), /delivery failed/);
    fail = false;
    assert.equal(await alert('sqlite_backup_failed'), 'sent');
    assert.equal(await alert('sqlite_backup_failed'), 'suppressed');
    assert.equal(await alert('sqlite_backup_status_unhealthy'), 'sent');
    time += 24 * 60 * 60 * 1000;
    assert.equal(await alert('sqlite_backup_failed'), 'sent');
    assert.equal(calls, 4);
    time -= 1;
    await assert.rejects(alert('sqlite_backup_failed'), /timestamp/);
});

test('concurrent alerts do not falsely report successful delivery', async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-alert-lock-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    let finish;
    const pending = sendDeduplicatedBackupAlert('sqlite_backup_failed', 'operator@example.test', directory,
      () => new Promise(resolve => { finish = resolve; }));
    await assert.rejects(sendDeduplicatedBackupAlert('sqlite_backup_failed', 'operator@example.test', directory,
      async () => ({ status: 'sent' })), /EEXIST/);
    finish({ status: 'failed' });
    await assert.rejects(pending, /delivery failed/);
    assert.equal(await sendDeduplicatedBackupAlert('sqlite_backup_failed', 'operator@example.test', directory,
      async () => ({ status: 'sent' })), 'sent');
});

test('stale alert lock from an exited process is safely reclaimed', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-alert-stale-lock-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const lock = path.join(directory, 'alert.lock');
  const now = Date.now();
  fs.writeFileSync(lock, JSON.stringify({ pid: 2147483647, startedAt: now - 10 * 60 * 1000 }), { mode: 0o600 });
  const lease = acquireAlertLock(lock, directory, now);
  fs.closeSync(lease.fd);
  fs.unlinkSync(lock);
  assert.throws(() => {
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: now - 10 * 60 * 1000 }), { mode: 0o600 });
    acquireAlertLock(lock, directory, now);
  }, /active/);
});

test('stale alert lock from a reused PID is reclaimed on Linux', {
  skip: process.platform !== 'linux'
}, t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-alert-reused-pid-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const lock = path.join(directory, 'alert.lock');
  const now = Date.now();
  fs.writeFileSync(lock, JSON.stringify({
    pid: process.pid,
    startedAt: now - 10 * 60 * 1000,
    processStartTicks: '0'
  }), { mode: 0o600 });
  const lease = acquireAlertLock(lock, directory, now);
  assert.notEqual(JSON.parse(fs.readFileSync(lock, 'utf8')).processStartTicks, '0');
  fs.closeSync(lease.fd);
  fs.unlinkSync(lock);
});

test('concurrent stale-lock reclaimers cannot remove the replacement lock', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-alert-stale-race-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const lock = path.join(directory, 'alert.lock');
  const now = Date.now();
  fs.writeFileSync(lock, JSON.stringify({
    pid: 2147483647,
    startedAt: now - 10 * 60 * 1000,
    processStartTicks: '1'
  }), { mode: 0o600 });
  const first = acquireAlertLock(lock, directory, now);
  assert.throws(() => acquireAlertLock(lock, directory, now), /active/);
  const replacement = JSON.parse(fs.readFileSync(lock, 'utf8'));
  assert.equal(replacement.nonce, first.record.nonce);
  fs.closeSync(first.fd);
  fs.unlinkSync(lock);
});

test('external freshness command uses the Resend adapter and suppresses repeated alerts', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-alert-integration-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const requests = path.join(directory, 'requests');
  const mock = path.join(directory, 'mock.js');
  fs.writeFileSync(mock, `
    require(${JSON.stringify(path.resolve(__dirname, 'fixtures/staging-email-provider.js'))});
    global.fetch = async (url, options) => {
      if (url !== 'https://api.resend.com/emails' || options.redirect !== 'error') throw new Error('Unexpected request');
      require('node:fs').appendFileSync(process.env.TEST_REQUESTS, 'sent\\n');
      return { ok: true, status: 200 };
    };
  `);
  const env = {
    PATH: process.env.PATH, NODE_ENV: 'production', NODE_OPTIONS: `--require=${mock}`,
    ADMIN_EMAIL: 'admin@propinet.test', RESEND_API_KEY: 're_test',
    EMAIL_FROM: 'noreply@mail.staging.propinetglobal.com',
    RENDER: 'true', RENDER_SERVICE_ID: 'srv-dcbn944ipgvc73fjjv1g',
    RENDER_GIT_BRANCH: 'release/staging-2026-12-01',
    STAGING_EMAIL_ONLY: 'true', STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED: 'true',
    STAGING_EMAIL_ALLOWLIST: 'admin@propinet.test',
    AUTHENTICATION_ENABLED: 'false', MARKETPLACE_ENABLED: 'false',
    ENQUIRIES_ENABLED: 'false', PAYMENTS_ENABLED: 'false', BACKUP_ALERT_EMAIL: 'admin@propinet.test',
    BACKUP_ALERT_STATE_DIR: directory, TEST_REQUESTS: requests
  };
  const command = path.resolve(__dirname, '../scripts/check-backup-freshness.js');
  const args = [command, '--status-file', path.join(directory, 'missing-status'),
    '--max-age-seconds', '60', '--max-snapshot-age-seconds', '60',
    '--alert-command', path.resolve(__dirname, '../scripts/backup-alert.js')];
  for (let i = 0; i < 2; i += 1) {
    const result = spawnSync(process.execPath, args, { env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /MISSING/);
    assert.equal(result.stderr.includes('synthetic-key'), false);
  }
  assert.equal(fs.readFileSync(requests, 'utf8'), 'sent\n');
});
