const assert = require('node:assert/strict');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { hasWritableMount, validateSqliteMount } = require('../src/sqlite-mount-check');
const { verifyReadyDeployment } = require('../scripts/verify-staging-deployment');

test('mount detection requires an exact writable mount, including escaped paths', () => {
  const info = '42 1 0:42 / /app/data rw,nosuid - ext4 /dev/example rw\n'
    + '43 1 0:43 / /app/with\\040space ro - ext4 /dev/example ro\n';
  assert.equal(hasWritableMount(info, '/app/data'), true);
  assert.equal(hasWritableMount(info, '/app/data/nested'), false);
  assert.equal(hasWritableMount(info, '/app/with space'), false);
  assert.equal(hasWritableMount(info.replace(' ro -', ' rw -'), '/app/with space'), true);
});

test('mount guard rejects invalid database placement and absent mounts', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-mount-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  assert.doesNotThrow(() => validateSqliteMount({}));
  assert.throws(() => validateSqliteMount({
    REQUIRED_SQLITE_MOUNT_PATH: directory,
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: path.join(directory, 'nested', 'db.sqlite')
  }), /directly inside/);
  assert.throws(() => validateSqliteMount({
    REQUIRED_SQLITE_MOUNT_PATH: directory,
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: path.join(directory, 'db.sqlite')
  }), /missing or not writable/);
});

test('server refuses a missing required mount before creating the database', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-mount-startup-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = path.join(directory, 'db.sqlite');
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../server.js')], {
    cwd: directory,
    env: {
      PATH: process.env.PATH, NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1',
      DATABASE_BACKEND: 'sqlite', DATABASE_PATH: database,
      REQUIRED_SQLITE_MOUNT_PATH: directory
    },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Required SQLite mount is missing or not writable/);
  assert.equal(fs.existsSync(database), false);
});

test('staging startup rejects production frontend origins before opening SQLite', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-origin-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = path.join(directory, 'db.sqlite');
  for (const [origin, staging] of [
    ['https://propinetglobal.com', { STAGING_EMAIL_ONLY: 'true' }],
    ['https://WWW.PROPINETGLOBAL.COM.:8443', { STAGING_EMAIL_ONLY: ' true ' }],
    ['https://PROPINETGLOBALCOM.NETLIFY.APP.:8443', { STAGING_EMAIL_ONLY: 'true' }],
    ['https://api.propinetglobal.com', { STAGING_BACKUP_ENABLED: 'true' }]
  ]) {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, '../server.js')], {
      cwd: directory,
      env: {
        PATH: process.env.PATH, NODE_ENV: 'production',
        JWT_SECRET: 'synthetic-unique-secret-for-production-staging-tests',
        DATABASE_BACKEND: 'sqlite', DATABASE_PATH: database,
        CORS_ORIGIN: origin, ...staging
      },
      encoding: 'utf8',
      timeout: 10000
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /production API hostname or frontend hostname/);
    assert.equal(fs.existsSync(database), false);
  }
});

test('production-mode staging requires its single approved CORS origin before opening SQLite', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-cors-config-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = path.join(directory, 'db.sqlite');
  for (const [cors, extra, expected] of [
    ['', {}, /requires CORS_ORIGIN/],
    [undefined, { COR_ORIGIN: 'https://propinet-global-staging-1208.onrender.com' }, /requires CORS_ORIGIN/],
    [undefined, { CORS_ORIGINCOR_ORIGIN: 'https://propinet-global-staging-1208.onrender.com' }, /requires CORS_ORIGIN/],
    ['*', {}, /valid HTTP or HTTPS origins/],
    ['https://other.example.test', {}, /approved Render service origin/],
    ['https://propinet-global-staging-1208.onrender.com,', {}, /exactly one approved CORS origin/],
    ['https://propinet-global-staging-1208.onrender.com,https://other.example.test', {}, /exactly one approved CORS origin/]
  ]) {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, '../server.js')], {
      cwd: directory,
      env: {
        PATH: process.env.PATH, NODE_ENV: 'production',
        JWT_SECRET: 'synthetic-unique-secret-for-production-staging-tests',
        DATABASE_BACKEND: 'sqlite', DATABASE_PATH: database,
        STAGING_EMAIL_ONLY: 'true', ...(cors === undefined ? {} : { CORS_ORIGIN: cors }), ...extra
      },
      encoding: 'utf8',
      timeout: 10000
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.equal(fs.existsSync(database), false);
  }
});

test('staging CORS permits its origin and preflight without enabling customer authentication', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-cors-http-'));
  const origin = 'https://propinet-global-staging-1208.onrender.com';
  const child = spawn(process.execPath, [path.resolve(__dirname, '../server.js')], {
    cwd: directory,
    env: {
      PATH: process.env.PATH, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '0',
      NODE_OPTIONS: `--require=${path.resolve(__dirname, 'fixtures/staging-email-provider.js')}`,
      RENDER: 'true', RENDER_SERVICE_ID: 'srv-dcbn944ipgvc73fjjv1g',
      RENDER_GIT_BRANCH: 'release/staging-2026-12-01',
      JWT_SECRET: 'synthetic-unique-secret-for-production-staging-tests',
      ADMIN_EMAIL: 'admin@propinet.test', ADMIN_PASSWORD: 'synthetic-password-for-staging-tests',
      DATABASE_BACKEND: 'sqlite', DATABASE_PATH: path.join(directory, 'db.sqlite'),
      CORS_ORIGIN: origin, STAGING_EMAIL_ONLY: 'true',
      STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED: 'true',
      STAGING_EMAIL_ALLOWLIST: 'admin@propinet.test',
      RESEND_API_KEY: 're_test', EMAIL_FROM: 'noreply@mail.staging.propinetglobal.com',
      AUTHENTICATION_ENABLED: 'false', MARKETPLACE_ENABLED: 'false', ENQUIRIES_ENABLED: 'false',
      PAYMENTS_ENABLED: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('close', resolve));
      child.kill('SIGTERM');
      await exited;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  let port;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    port = stdout.match(/API running on http:\/\/localhost:(\d+)/)?.[1];
    if (port || child.exitCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(port, `Staging server did not start: ${stderr}`);
  const base = `http://127.0.0.1:${port}`;
  const sameOrigin = await fetch(`${base}/api/health`);
  assert.equal(sameOrigin.status, 200);
  const preflight = await fetch(`${base}/api/auth/me`, {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization,content-type'
    }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/i);
  for (const headers of [{ Origin: origin }, { Origin: origin, Authorization: 'Bearer invalid' }]) {
    const disabledAuth = await fetch(`${base}/api/auth/me`, { headers });
    assert.equal(disabledAuth.status, 503);
    assert.equal(disabledAuth.headers.get('access-control-allow-origin'), origin);
  }
  for (const deniedOrigin of ['https://propinetglobal.com', 'https://other.example.test', 'null', '*']) {
    const response = await fetch(`${base}/api/health`, {
      headers: { Origin: deniedOrigin, Authorization: 'Bearer invalid' }
    });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
  const verified = await verifyReadyDeployment({
    origin, frontendOrigin: origin, attempts: 1,
    fetchImpl: (url, options) => {
      const target = new URL(url);
      assert.equal(target.origin, origin);
      return fetch(`${base}${target.pathname}${target.search}`, options);
    }
  });
  assert.equal(verified.restrictions.features.authentication, false);
});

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
      BACKUP_DIR: path.join(directory, 'backups'),
      STAGING_BACKUP_ENABLED: 'true', STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
      BACKUP_AGE_RECIPIENT: 'age1synthetic',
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

test('production-mode staging starts without Twilio while customer features remain disabled', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-email-startup-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const alert = path.resolve(__dirname, '../scripts/backup-alert.js');
  fs.writeFileSync(path.join(directory, 'age'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const server = path.resolve(__dirname, '../server.js');
  const script = `
    const Module = require('node:module');
    const original = Module._load;
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === process.env.TEST_SERVER && request === './scripts/transfer-r2-backup') return { createAdapter() {} };
      if (parent?.filename === process.env.TEST_SERVER && request === './scripts/schedule-sqlite-backup') return {
        startScheduler() {
          process.send('started');
          return { async stop() { return true; } };
        }
      };
      return original.call(this, request, parent, isMain);
    };
    require(process.env.TEST_SERVER);
  `;
  const child = spawn(process.execPath, ['-e', script], {
    cwd: directory,
    env: {
      PATH: `${directory}:${process.env.PATH}`, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '0',
      NODE_OPTIONS: `--require=${path.resolve(__dirname, 'fixtures/staging-email-provider.js')}`,
      RENDER: 'true', RENDER_SERVICE_ID: 'srv-dcbn944ipgvc73fjjv1g',
      RENDER_GIT_BRANCH: 'release/staging-2026-12-01',
      JWT_SECRET: 'synthetic-unique-secret-for-production-staging-tests',
      ADMIN_EMAIL: 'admin@propinet.test', ADMIN_PASSWORD: 'synthetic-password-for-staging-tests',
      CORS_ORIGIN: 'https://propinet-global-staging-1208.onrender.com', RESEND_API_KEY: 're_test',
      EMAIL_FROM: 'noreply@mail.staging.propinetglobal.com', STAGING_EMAIL_ONLY: 'true',
      STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED: 'true',
      STAGING_EMAIL_ALLOWLIST: 'admin@propinet.test',
      AUTHENTICATION_ENABLED: 'false', MARKETPLACE_ENABLED: 'false', ENQUIRIES_ENABLED: 'false',
      PAYMENTS_ENABLED: 'false', DATABASE_BACKEND: 'sqlite', DATABASE_PATH: path.join(directory, 'source.db'),
      STAGING_BACKUP_ENABLED: 'true', STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
      BACKUP_AGE_RECIPIENT: 'age1synthetic',
      BACKUP_ALERT_EMAIL: 'admin@propinet.test', BACKUP_ALERT_STATE_DIR: path.join(directory, 'backups'),
      BACKUP_ALERT_COMMAND: alert, TEST_SERVER: server
    },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  });
  let errors = '';
  let started = false;
  child.stderr.on('data', data => { errors += data; });
  child.on('message', message => { if (message === 'started') { started = true; child.kill('SIGTERM'); } });
  const outcome = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Application did not shut down.')); }, 10000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
  assert.equal(started, true, errors);
  assert.equal(outcome.signal, null);
  assert.equal(outcome.code, 0, errors);
});

test('staging email-only mode rejects custom backup alert commands before database initialization', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-custom-alert-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = path.join(directory, 'source.db');
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../server.js')], {
    cwd: directory,
    env: {
      PATH: process.env.PATH, NODE_ENV: 'development', PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1', DATABASE_BACKEND: 'sqlite', DATABASE_PATH: database,
      STAGING_BACKUP_ENABLED: 'true', STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
      BACKUP_AGE_RECIPIENT: 'age1synthetic', BACKUP_ALERT_COMMAND: path.join(directory, 'custom-alert'),
      STAGING_EMAIL_ONLY: 'true', AUTHENTICATION_ENABLED: 'false', MARKETPLACE_ENABLED: 'false',
      ENQUIRIES_ENABLED: 'false', PAYMENTS_ENABLED: 'false'
    },
    encoding: 'utf8', timeout: 10000
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /require the bundled recovery alert adapter/);
  assert.equal(fs.existsSync(database), false);
});

test('staging startup rejects a backup directory inconsistent with its SQLite disk', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-backup-path-'));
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
      return original.call(this, request, parent, isMain);
    };
    require(process.env.TEST_SERVER);
  `;
  for (const dataDirectory of [directory, path.join(directory, 'new-data')]) {
    const database = path.join(dataDirectory, 'source.db');
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: directory,
      env: {
        PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory, NODE_ENV: 'development',
        PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1', PORT: '0',
        DATABASE_BACKEND: 'sqlite', DATABASE_PATH: database,
        STAGING_BACKUP_ENABLED: 'true', STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
        BACKUP_AGE_RECIPIENT: 'age1synthetic',
        BACKUP_DIR: path.join(dataDirectory, 'other-backups'),
        BACKUP_ALERT_COMMAND: alert, TEST_SERVER: server
      },
      encoding: 'utf8',
      timeout: 5000
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /BACKUP_DIR must match the staging SQLite backup directory/);
    assert.equal(fs.existsSync(database), false);
  }
  const alias = path.join(directory, 'alias');
  fs.symlinkSync(directory, alias);
  const aliasDirectory = path.join(alias, 'new-aliased-data');
  const database = path.join(aliasDirectory, 'source.db');
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: directory,
    env: {
      PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory, NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1', PORT: '0',
      DATABASE_BACKEND: 'sqlite', DATABASE_PATH: database,
      STAGING_BACKUP_ENABLED: 'true', STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
      BACKUP_AGE_RECIPIENT: 'age1synthetic',
      BACKUP_DIR: path.join(aliasDirectory, 'backups'),
      BACKUP_ALERT_COMMAND: alert, TEST_SERVER: server
    },
    encoding: 'utf8',
    timeout: 5000
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /BACKUP_DIR must match the staging SQLite backup directory/);
  assert.equal(fs.existsSync(database), false);
});

test('staging startup rejects a relative backup alert state directory before opening SQLite', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-alert-path-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'age'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const server = path.resolve(__dirname, '../server.js');
  const database = path.join(directory, 'new-data', 'source.db');
  const script = `
    const Module = require('node:module');
    const original = Module._load;
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === process.env.TEST_SERVER && request === './scripts/transfer-r2-backup') return { createAdapter() {} };
      return original.call(this, request, parent, isMain);
    };
    require(process.env.TEST_SERVER);
  `;
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: directory,
    env: {
      PATH: `${directory}:${process.env.PATH}`, TMPDIR: directory, NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1', PORT: '0',
      DATABASE_BACKEND: 'sqlite', DATABASE_PATH: database,
      STAGING_BACKUP_ENABLED: 'true', STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
      BACKUP_AGE_RECIPIENT: 'age1synthetic', BACKUP_ALERT_EMAIL: 'admin@staging.example.test',
      BACKUP_ALERT_STATE_DIR: 'app/data/backups',
      BACKUP_ALERT_COMMAND: path.resolve(__dirname, '../scripts/backup-alert.js'), TEST_SERVER: server
    },
    encoding: 'utf8',
    timeout: 5000
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /BACKUP_ALERT_STATE_DIR must match the private staging backup directory/);
  assert.equal(fs.existsSync(database), false);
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
      STAGING_BACKUP_ENABLED: 'true', STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
      BACKUP_AGE_RECIPIENT: 'age1synthetic',
      BACKUP_ALERT_COMMAND: path.resolve(__dirname, '../scripts/backup-alert.js')
    },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /valid recovery alert email/);
  assert.equal(fs.existsSync(path.join(directory, 'source.db')), false);
});

test('staging startup requires explicit approval before an immediate R2 write', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-write-approval-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const alert = path.join(directory, 'alert');
  fs.writeFileSync(alert, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const schedulerMarker = path.join(directory, 'scheduler-loaded');
  const script = `
    const Module = require('node:module');
    const original = Module._load;
    Module._load = function(request, parent, isMain) {
      if (request === './scripts/schedule-sqlite-backup') {
        require('node:fs').writeFileSync(process.env.TEST_SCHEDULER_MARKER, 'loaded');
      }
      return original.call(this, request, parent, isMain);
    };
    require(process.env.TEST_SERVER);
  `;
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: directory,
    env: {
      PATH: process.env.PATH, TMPDIR: directory, NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1', PORT: '0',
      DATABASE_BACKEND: 'sqlite', DATABASE_PATH: path.join(directory, 'source.db'),
      STAGING_BACKUP_ENABLED: 'true', BACKUP_AGE_RECIPIENT: 'age1synthetic',
      BACKUP_ALERT_COMMAND: alert,
      TEST_SERVER: path.resolve(__dirname, '../server.js'),
      TEST_SCHEDULER_MARKER: schedulerMarker
    },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /explicit approval.*immediate encrypted R2 write/);
  assert.equal(fs.existsSync(schedulerMarker), false);
  assert.equal(fs.existsSync(path.join(directory, 'source.db')), false);
});

test('missing backup approval leaves an existing SQLite database unchanged', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-staging-existing-db-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = path.join(directory, 'source.db');
  const connection = new (require('better-sqlite3'))(database);
  connection.exec('CREATE TABLE marker (value TEXT); INSERT INTO marker VALUES (\'synthetic\')');
  connection.close();
  const original = fs.readFileSync(database);
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../server.js')], {
    cwd: directory,
    env: {
      PATH: process.env.PATH, NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true', HOST: '127.0.0.1',
      DATABASE_BACKEND: 'sqlite', DATABASE_PATH: database, STAGING_BACKUP_ENABLED: 'true'
    },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /explicit approval.*immediate encrypted R2 write/);
  assert.deepEqual(fs.readFileSync(database), original);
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
      STAGING_BACKUP_ENABLED: 'true', STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
      BACKUP_AGE_RECIPIENT: 'age1invalid',
      BACKUP_ALERT_COMMAND: alert
    },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /working age executable and valid public recipient/);
  assert.equal(fs.existsSync(path.join(directory, 'source.db')), false);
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
      STAGING_BACKUP_ENABLED: 'true', STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
      BACKUP_AGE_RECIPIENT: value,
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
