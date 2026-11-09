const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');

const startApi = async (directory, environment) => {
  const process = spawn(global.process.execPath, ['server.js'], {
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
  JWT_SECRET: 'production-jwt-secret-that-is-long-enough-for-tests',
  ADMIN_EMAIL: 'secure-admin@propinet.test',
  ADMIN_PASSWORD: 'production-admin-password',
  CORS_ORIGIN: 'https://propinet.test',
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

test('production disables the reused default administrator credentials', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-admin-bootstrap-'));
  let server;
  t.after(async () => {
    await stopApi(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  seedDefaultAdmin(directory);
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
});

test('production rotates a reused default administrator password when retaining its email', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-admin-rotation-'));
  let server;
  t.after(async () => {
    await stopApi(server);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  seedDefaultAdmin(directory);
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
});
