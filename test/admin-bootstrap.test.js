const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const jwt = require('jsonwebtoken');

const startApi = async (directory, environment, { demoteAdminAfterAuthentication = false } = {}) => {
  const serverScript = demoteAdminAfterAuthentication ? `
    const Database = require('better-sqlite3');
    const workerThreads = require('node:worker_threads');
    const OriginalWorker = workerThreads.Worker;
    let demoted = false;
    workerThreads.Worker = class extends OriginalWorker {
      postMessage(message, ...options) {
        const sql = message?.payload?.sql?.replace(/\\s+/g, ' ').trim();
        if (!demoted && message?.operation === 'query'
          && sql === 'SELECT id, email, role, is_admin, auth_token_version FROM users WHERE id = ?') {
          this.once('message', response => {
            if (response.id !== message.id) return;
            const user = response.result?.rows?.[0];
            if (user?.is_admin) {
              const concurrentDatabase = new Database(process.env.DATABASE_PATH);
              try {
                concurrentDatabase.prepare('UPDATE users SET is_admin = 0 WHERE id = ?').run(user.id);
                demoted = true;
              } finally {
                concurrentDatabase.close();
              }
            }
          });
        }
        return super.postMessage(message, ...options);
      }
    };
    require('./server');
  ` : `require('./server');`;
  const process = spawn(global.process.execPath, ['-e', serverScript], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...global.process.env,
      NODE_ENV: 'development',
      PORT: '0',
      DATABASE_PATH: path.join(directory, 'nested', 'data', 'test.sqlite'),
      ADMIN_EMAIL: '',
      ADMIN_PASSWORD: '',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      TWILIO_ACCOUNT_SID: '',
      TWILIO_AUTH_TOKEN: '',
      TWILIO_FROM_NUMBER: '',
      ...environment
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverOutput = '';
  let serverErrors = '';
  process.stdout.setEncoding('utf8');
  process.stdout.on('data', chunk => { serverOutput += chunk; });
  process.stderr.setEncoding('utf8');
  process.stderr.on('data', chunk => { serverErrors += chunk; });

  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (process.exitCode !== null || process.signalCode !== null) break;
    const listeningPort = Number(serverOutput.match(/API running on http:\/\/localhost:(\d+)/)?.[1]);
    if (Number.isSafeInteger(listeningPort) && listeningPort > 0) {
      const baseUrl = `http://127.0.0.1:${listeningPort}`;
      try {
        if ((await fetch(`${baseUrl}/api/health`)).ok) return { process, baseUrl };
      } catch {}
    }
    try {
      await new Promise(resolve => setTimeout(resolve, 100));
    } catch {}
  }

  if (process.exitCode === null && process.signalCode === null) process.kill('SIGTERM');
  throw new Error(`API server did not start. stdout: ${serverOutput}; stderr: ${serverErrors}`);
};

const stopApi = async (server) => {
  if (!server || server.process.exitCode !== null) return;
  const exited = once(server.process, 'exit');
  server.process.kill('SIGTERM');
  let timer;
  try {
    await Promise.race([
      exited,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('API server did not stop.')), 5000);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const login = async (baseUrl, email, password) => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  return { response, body: await response.json() };
};

const productionConfig = {
  NODE_ENV: 'production',
  DATABASE_BACKEND: 'sqlite',
  DATABASE_URL: '',
  LOCAL_POSTGRES_ENABLED: '',
  LOCAL_POSTGRES_URL: '',
  LOCAL_POSTGRES_DATABASE: '',
  LOCAL_POSTGRES_SCHEMA: '',
  JWT_SECRET: 'synthetic-production-jwt-secret-for-test-bootstrap',
  ADMIN_EMAIL: 'secure-admin@propinet.test',
  ADMIN_PASSWORD: 'synthetic-admin-password-for-tests',
  CORS_ORIGIN: 'https://propinet.test',
  AUTHENTICATION_ENABLED: 'true',
  MARKETPLACE_ENABLED: 'true',
  ENQUIRIES_ENABLED: 'true',
  RESEND_API_KEY: 'test-resend-key',
  EMAIL_FROM: 'Propinet Global <notifications@propinet.test>',
  TWILIO_ACCOUNT_SID: `AC${'1'.repeat(32)}`,
  TWILIO_AUTH_TOKEN: 'test-twilio-token',
  TWILIO_FROM_NUMBER: '+15555550123'
};

const seedDefaultAdmin = (directory) => {
  const databasePath = path.join(directory, 'nested', 'data', 'test.sqlite');
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const seedScript = `
    const Database = require('better-sqlite3');
    const bcrypt = require('bcryptjs');
    const database = new Database(process.env.DATABASE_PATH);
    database.exec(\`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'buyer',
      is_admin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
    \`);
    database.prepare(\`
    INSERT INTO users (name, email, password_hash, role, is_admin)
    VALUES (?, ?, ?, ?, 1)
    \`).run(
      'System Administrator',
      'admin@propinet.global',
      bcrypt.hashSync('Admin@1234', 12),
      'administrator'
    );
    database.close();
  `;
  const result = spawnSync(global.process.execPath, ['-e', seedScript], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...global.process.env, DATABASE_PATH: databasePath },
    encoding: 'utf8'
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Could not create the SQLite administrator fixture: ${result.stderr}`);
  }
};

const startSecondApi = databasePath => spawnSync(global.process.execPath, ['server.js'], {
  cwd: path.resolve(__dirname, '..'),
  env: {
    ...global.process.env,
    ...productionConfig,
    PORT: '0',
    DATABASE_PATH: databasePath
  },
  encoding: 'utf8',
  timeout: 10000
});

const assertSecondApiRejected = databasePath => {
  const secondProcess = startSecondApi(databasePath);
  assert.ifError(secondProcess.error);
  assert.notEqual(secondProcess.status, 0);
  assert.match(secondProcess.stderr, /SQLite supports one API process per database/);

  const asyncProcess = spawnSync(global.process.execPath, ['-e', `
    const createDatabase = require('./src/async-database');
    createDatabase(process.env).then(async database => {
      await database.close();
    }).catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  `], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...global.process.env, ...productionConfig, DATABASE_PATH: databasePath },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.ifError(asyncProcess.error);
  assert.notEqual(asyncProcess.status, 0);
  assert.match(asyncProcess.stderr, /SQLite supports one API process per database/);
};

test('production disables the reused default administrator credentials', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-admin-bootstrap-'));
  let server;
  t.after(async () => {
    await stopApi(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  seedDefaultAdmin(directory);
  const oldToken = jwt.sign({ sub: 1, authTokenVersion: 0 }, productionConfig.JWT_SECRET);
  server = await startApi(directory, productionConfig);

  const allowed = await fetch(`${server.baseUrl}/api/health`, {
    headers: { Origin: productionConfig.CORS_ORIGIN }
  });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('access-control-allow-origin'), productionConfig.CORS_ORIGIN);
  const denied = await fetch(`${server.baseUrl}/api/health`, {
    headers: { Origin: 'https://untrusted.test' }
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);

  assert.equal(
    (await login(server.baseUrl, productionConfig.ADMIN_EMAIL, productionConfig.ADMIN_PASSWORD)).response.status,
    200
  );
  assert.equal((await login(server.baseUrl, 'admin@propinet.global', 'Admin@1234')).response.status, 401);
  assert.equal((await fetch(`${server.baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${oldToken}` }
  })).status, 401);
});

test('new administrator authenticates with the complete long UTF-8 password', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-admin-long-password-'));
  let server;
  t.after(async () => {
    await stopApi(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const password = `${'密'.repeat(30)}x`;
  server = await startApi(directory, { ...productionConfig, ADMIN_PASSWORD: password });
  assert.equal((await login(server.baseUrl, productionConfig.ADMIN_EMAIL, password)).response.status, 200);
  assert.equal((await login(server.baseUrl, productionConfig.ADMIN_EMAIL, `${password}suffix`)).response.status, 401);
});

test('production rotates a reused default administrator password when retaining its email', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-admin-rotation-'));
  let server;
  t.after(async () => {
    await stopApi(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  seedDefaultAdmin(directory);
  const oldToken = jwt.sign({ sub: 1, authTokenVersion: 0 }, productionConfig.JWT_SECRET);
  server = await startApi(directory, {
    ...productionConfig,
    ADMIN_EMAIL: 'admin@propinet.global'
  });

  assert.equal(
    (await login(server.baseUrl, 'admin@propinet.global', 'Admin@1234')).response.status,
    401
  );
  assert.equal(
    (await login(server.baseUrl, 'admin@propinet.global', productionConfig.ADMIN_PASSWORD)).response.status,
    200
  );
  assert.equal((await fetch(`${server.baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${oldToken}` }
  })).status, 401);
});

test('refuses to remove the last administrator after a concurrent demotion', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-last-admin-'));
  let server;
  t.after(async () => {
    await stopApi(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  seedDefaultAdmin(directory);
  server = await startApi(
    directory,
    productionConfig,
    { demoteAdminAfterAuthentication: true }
  );

  const adminLogin = await login(
    server.baseUrl,
    productionConfig.ADMIN_EMAIL,
    productionConfig.ADMIN_PASSWORD
  );
  assert.equal(adminLogin.response.status, 200);

  const databasePath = path.join(directory, 'nested', 'data', 'test.sqlite');
  const database = new Database(databasePath);
  let lastAdministratorId;
  try {
    const insertedAdmin = database.prepare(`
      INSERT INTO users (name, email, password_hash, role, is_admin)
      VALUES (?, ?, ?, ?, 1)
    `).run('Second Administrator', 'second-admin@propinet.test', 'unused-test-hash', 'administrator');
    lastAdministratorId = Number(insertedAdmin.lastInsertRowid);
  } finally {
    database.close();
  }

  const removal = await fetch(`${server.baseUrl}/api/admin/users/${lastAdministratorId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminLogin.body.token}` }
  });
  assert.equal(removal.status, 400);
  assert.deepEqual(await removal.json(), {
    message: 'The last administrator account cannot be removed.'
  });

  const verifyDatabase = new Database(databasePath);
  try {
    assert.equal(verifyDatabase.prepare('SELECT COUNT(*) AS total FROM users WHERE is_admin = 1').get().total, 1);
    assert.ok(verifyDatabase.prepare('SELECT id FROM users WHERE id = ?').get(lastAdministratorId));
  } finally {
    verifyDatabase.close();
  }
});

test('demotion immediately removes administrator access from an existing token', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-admin-demotion-'));
  let server;
  t.after(async () => {
    await stopApi(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  seedDefaultAdmin(directory);
  server = await startApi(directory, productionConfig);
  const adminLogin = await login(
    server.baseUrl,
    productionConfig.ADMIN_EMAIL,
    productionConfig.ADMIN_PASSWORD
  );
  assert.equal(adminLogin.response.status, 200);

  const database = new Database(path.join(directory, 'nested', 'data', 'test.sqlite'));
  try {
    assert.equal(
      database.prepare('UPDATE users SET is_admin = 0 WHERE email = ?')
        .run(productionConfig.ADMIN_EMAIL).changes,
      1
    );
  } finally {
    database.close();
  }

  const dashboard = await fetch(`${server.baseUrl}/api/admin/dashboard`, {
    headers: { Authorization: `Bearer ${adminLogin.body.token}` }
  });
  assert.equal(dashboard.status, 403);
  assert.deepEqual(await dashboard.json(), { message: 'Admin access required.' });
});

test('rejects a second API process using the same SQLite database and restarts after clean shutdown', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-single-api-'));
  let server;
  t.after(async () => {
    await stopApi(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  seedDefaultAdmin(directory);
  server = await startApi(directory, productionConfig);

  const databasePath = path.join(directory, 'nested', 'data', 'test.sqlite');
  const databaseDirectory = path.dirname(databasePath);
  assert.equal(fs.statSync(databaseDirectory).mode & 0o777, 0o700);
  assert.equal(fs.statSync(databasePath).mode & 0o777, 0o600);
  for (const databaseFile of [
    databasePath,
    `${databasePath}-wal`,
    `${databasePath}-shm`
  ]) {
    assert.equal(
      fs.existsSync(databaseFile),
      true,
      `${databaseFile} should exist while the API is active`
    );
    assert.equal(fs.statSync(databaseFile).mode & 0o777, 0o600);
    if (typeof process.getuid === 'function') {
      assert.equal(fs.statSync(databaseFile).uid, process.getuid());
    }
  }
  assertSecondApiRejected(databasePath);

  await stopApi(server);
  server = null;
  assert.equal(fs.existsSync(`${databasePath}.instance-lock`), false);

  server = await startApi(directory, productionConfig);
  assert.equal(fs.statSync(databaseDirectory).mode & 0o777, 0o700);
  assert.equal(fs.statSync(databasePath).mode & 0o777, 0o600);
});

test('rejects a second API process using a hardlink to the SQLite database', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-hardlink-api-'));
  let server;
  t.after(async () => {
    await stopApi(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  seedDefaultAdmin(directory);
  server = await startApi(directory, productionConfig);
  const databasePath = path.join(directory, 'nested', 'data', 'test.sqlite');
  const hardlinkPath = path.join(directory, 'database-hardlink.sqlite');
  fs.linkSync(databasePath, hardlinkPath);

  assertSecondApiRejected(hardlinkPath);
  assert.equal(fs.existsSync(`${hardlinkPath}.instance-lock`), false);
});

test('rejects a second API process using a different symlink to the SQLite database', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-symlink-api-'));
  let server;
  t.after(async () => {
    await stopApi(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  seedDefaultAdmin(directory);
  const databasePath = path.join(directory, 'nested', 'data', 'test.sqlite');
  const firstLink = path.join(directory, 'first-link.sqlite');
  const secondLink = path.join(directory, 'second-link.sqlite');
  fs.symlinkSync(databasePath, firstLink);
  fs.symlinkSync(databasePath, secondLink);
  server = await startApi(directory, {
    ...productionConfig,
    DATABASE_PATH: firstLink
  });

  assert.equal(
    (await login(server.baseUrl, productionConfig.ADMIN_EMAIL, productionConfig.ADMIN_PASSWORD))
      .response.status,
    200
  );
  assertSecondApiRejected(secondLink);
});

test('rejects a dangling SQLite database symlink without creating its target', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-dangling-symlink-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const targetPath = path.join(directory, 'missing-target.sqlite');
  const linkPath = path.join(directory, 'dangling-link.sqlite');
  fs.symlinkSync(targetPath, linkPath);

  const result = startSecondApi(linkPath);
  assert.ifError(result.error);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /dangling symbolic link/);
  assert.equal(fs.existsSync(targetPath), false);
  assert.equal(fs.existsSync(`${linkPath}.instance-lock`), false);
});
