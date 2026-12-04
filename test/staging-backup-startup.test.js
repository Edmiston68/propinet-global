const assert = require('node:assert/strict');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('staging application starts and stops its scheduler on the SQLite disk', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-backup-startup-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const alert = path.join(directory, 'alert');
  fs.writeFileSync(alert, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  fs.writeFileSync(path.join(directory, 'age'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const server = path.resolve(__dirname, '../server.js');
  const script = `
    const Module = require('node:module');
    const original = Module._load;
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === process.env.TEST_SERVER && request === './scripts/transfer-r2-backup') return { createAdapter() {} };
      if (parent?.filename === process.env.TEST_SERVER && request === './scripts/schedule-sqlite-backup') return {
        startScheduler(config) {
          process.send({ event: 'started', source: config.options.source, dest: config.options.destDir,
            exportDir: config.options.exportDir, transfer: config.options.transferCommand, alert: config.alertCommand,
            interval: config.intervalSeconds });
          return { async stop() { process.send({ event: 'stopped' }); return true; } };
        }
      };
      return original.call(this, request, parent, isMain);
    };
    require(process.env.TEST_SERVER);
  `;
  const child = spawn(process.execPath, ['-e', script], {
    cwd: directory,
    env: {
      PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory, NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1', PORT: '0',
      DATABASE_BACKEND: 'sqlite', DATABASE_PATH: path.join(directory, 'source.db'),
      STAGING_BACKUP_ENABLED: 'true', BACKUP_AGE_RECIPIENT: 'age1synthetic',
      BACKUP_ALERT_COMMAND: alert, TEST_SERVER: server
    },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  });
  const messages = [];
  let errors = '';
  child.stderr.on('data', data => { errors += data; });
  child.on('message', message => { messages.push(message); if (message.event === 'started') child.kill('SIGTERM'); });
  const outcome = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Application did not shut down.')); }, 10000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
  assert.equal(outcome.signal, null);
  assert.equal(outcome.code, 0, errors);
  assert.deepEqual(messages.map(message => message.event), ['started', 'stopped']);
  assert.equal(messages[0].source, path.join(directory, 'source.db'));
  assert.equal(messages[0].dest, path.join(directory, 'backups'));
  assert.equal(messages[0].exportDir, path.join(directory, 'encrypted-backups'));
  assert.equal(messages[0].transfer, path.resolve(__dirname, '../scripts/transfer-r2-backup.js'));
  assert.equal(messages[0].alert, alert);
  assert.equal(messages[0].interval, 43200);
});

test('bundled recovery alert requires a recipient before staging startup', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-alert-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../server.js')], {
    cwd: directory,
    env: {
      PATH: process.env.PATH, TMPDIR: directory, NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1', PORT: '0',
      DATABASE_BACKEND: 'sqlite', DATABASE_PATH: path.join(directory, 'source.db'),
      STAGING_BACKUP_ENABLED: 'true', BACKUP_AGE_RECIPIENT: 'age1synthetic',
      BACKUP_ALERT_COMMAND: path.resolve(__dirname, '../scripts/backup-alert.js')
    },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /valid recovery alert email/);
});

test('staging backup rejects an invalid age recipient before starting the service', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-age-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const alert = path.join(directory, 'alert');
  fs.writeFileSync(alert, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  fs.writeFileSync(path.join(directory, 'age'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../server.js')], {
    cwd: directory,
    env: {
      PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory, NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1', PORT: '0',
      DATABASE_BACKEND: 'sqlite', DATABASE_PATH: path.join(directory, 'source.db'),
      STAGING_BACKUP_ENABLED: 'true', BACKUP_AGE_RECIPIENT: 'age1invalid',
      BACKUP_ALERT_COMMAND: alert
    },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /working age executable and valid public recipient/);
});

const ageAvailable = spawnSync('age', ['--version'], { stdio: 'ignore' }).status === 0
  && !spawnSync('age-keygen', ['--help'], { stdio: 'ignore' }).error;
if (process.env.REQUIRE_AGE_TESTS === 'true' && !ageAvailable) {
  throw new Error('REQUIRE_AGE_TESTS=true requires age and age-keygen.');
}

test('real age accepts a generated recipient and rejects an invalid one at startup', { skip: !ageAvailable }, t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-real-age-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const alert = path.join(directory, 'alert');
  fs.writeFileSync(alert, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const identity = path.join(directory, 'identity');
  execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore' });
  const recipient = execFileSync('age-keygen', ['-y', identity], { encoding: 'utf8' }).trim();
  const run = value => spawnSync(process.execPath, [path.resolve(__dirname, '../server.js')], {
    cwd: directory,
    env: {
      PATH: process.env.PATH, TMPDIR: directory, NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1', PORT: '0',
      DATABASE_BACKEND: 'sqlite', DATABASE_PATH: path.join(directory, 'source.db'),
      STAGING_BACKUP_ENABLED: 'true', BACKUP_AGE_RECIPIENT: value,
      BACKUP_ALERT_COMMAND: alert
    },
    encoding: 'utf8',
    timeout: 10000
  });
  const invalid = run('age1invalid');
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /working age executable and valid public recipient/);
  const valid = run(recipient);
  assert.notEqual(valid.status, 0);
  assert.match(valid.stderr, /R2 endpoint, bucket, prefix and credentials are required/);
});
