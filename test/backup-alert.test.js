const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');
const { sendBackupAlert } = require('../scripts/backup-alert');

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
