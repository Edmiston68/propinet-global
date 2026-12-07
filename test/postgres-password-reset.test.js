const assert = require('node:assert/strict');
const Module = require('node:module');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Client, Pool } = require('pg');
const bcrypt = require('bcryptjs');
const { validateLocalConnection } = require('../src/postgres-local-db');
const { PostgresDatabase } = require('../src/postgres-database');
const { cleanupPostgres } = require('./postgres-test-helpers');

const connectionString = process.env.TEST_POSTGRES_URL;
const databaseName = process.env.TEST_POSTGRES_DATABASE;
if (!['', 'true', 'false'].includes(process.env.REQUIRE_POSTGRES_TESTS || '')) {
  throw new Error('REQUIRE_POSTGRES_TESTS must be set to true or false.');
}
if (process.env.REQUIRE_POSTGRES_TESTS === 'true' && (!connectionString || !databaseName)) {
  throw new Error('REQUIRE_POSTGRES_TESTS=true requires TEST_POSTGRES_URL and TEST_POSTGRES_DATABASE.');
}

test('PostgreSQL password reset is expiring, single-use, atomic and revokes sessions', {
  skip: (!connectionString || !databaseName)
    && 'Set TEST_POSTGRES_URL and TEST_POSTGRES_DATABASE to an isolated loopback test database.'
}, async t => {
  const schema = `propinet_test_${process.pid}_${randomUUID().replaceAll('-', '')}`;
  validateLocalConnection(connectionString, {
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1',
    LOCAL_POSTGRES_ENABLED: 'true',
    LOCAL_POSTGRES_DATABASE: databaseName,
    LOCAL_POSTGRES_SCHEMA: schema
  });
  const admin = new Client({ connectionString });
  let database;
  let connected = false;
  t.after(() => cleanupPostgres({ client: admin, connected, schemas: [schema], databases: database ? [database] : [] }));
  await admin.connect();
  connected = true;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await admin.query(`
    CREATE TABLE "${schema}".users (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'buyer',
      is_admin INTEGER NOT NULL DEFAULT 0, auth_token_version INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE "${schema}".password_reset_tokens (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES "${schema}".users(id),
      auth_token_version INTEGER NOT NULL, expires_at BIGINT NOT NULL
    );
    CREATE TABLE "${schema}".auth_rate_limits (
      bucket_key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, window_started_at BIGINT NOT NULL
    );
  `);
  class IsolatedPool extends Pool {
    constructor(options) {
      super({ ...options, ssl: false, options: `-c search_path=${schema}` });
    }
  }
  database = new PostgresDatabase(
    { NODE_ENV: 'production', DATABASE_URL: connectionString },
    { PoolClass: IsolatedPool }
  );
  await database.initialize();

  const authPath = require.resolve('../src/auth');
  const originalLoad = Module._load;
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalAuthenticationEnabled = process.env.AUTHENTICATION_ENABLED;
  process.env.AUTHENTICATION_ENABLED = 'true';
  t.after(() => {
    if (originalAuthenticationEnabled === undefined) delete process.env.AUTHENTICATION_ENABLED;
    else process.env.AUTHENTICATION_ENABLED = originalAuthenticationEnabled;
  });
  let createAuth;
  try {
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    Module._load = function(request, parent, isMain) {
      if (request === './db' && parent?.filename === authPath) return {};
      return originalLoad.call(this, request, parent, isMain);
    };
    ({ createAuth } = require(authPath));
  } finally {
    Module._load = originalLoad;
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  }
  const deliveries = [];
  const auth = createAuth(database, { deliverPasswordReset: async delivery => deliveries.push(delivery) });
  const email = 'postgres-reset@example.test';
  const original = 'original-password';
  const registration = await auth.registerUser({ name: 'Reset Test', email, password: original });
  await auth.requestPasswordReset({ email: 'unknown@example.test' });
  assert.equal(deliveries.length, 0);
  await auth.requestPasswordReset({ email });
  const first = deliveries[0].token;
  assert.match(first, /^[a-f0-9]{64}$/);
  const stored = await database.query('SELECT token_hash, expires_at FROM password_reset_tokens');
  assert.equal(stored.rows[0].token_hash, createHash('sha256').update(first).digest('hex'));
  assert.ok(Number(stored.rows[0].expires_at) > Date.now());
  await assert.rejects(auth.resetPassword({ token: randomBytes(32).toString('hex'), newPassword: 'new-password' }), /Invalid or expired/);
  await database.query('UPDATE password_reset_tokens SET expires_at = $1', [Date.now() - 1]);
  await assert.rejects(auth.resetPassword({ token: first, newPassword: 'new-password' }), /Invalid or expired/);

  await auth.requestPasswordReset({ email });
  await auth.requestPasswordReset({ email });
  const [, second, third] = deliveries.map(delivery => delivery.token);
  assert.notEqual(second, third);
  const outcomes = await Promise.allSettled([
    auth.resetPassword({ token: second, newPassword: 'new-password-one' }),
    auth.resetPassword({ token: second, newPassword: 'new-password-two' })
  ]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter(result => result.status === 'rejected').length, 1);
  await assert.rejects(auth.resetPassword({ token: second, newPassword: 'new-password' }), /Invalid or expired/);
  await assert.rejects(auth.resetPassword({ token: third, newPassword: 'new-password' }), /Invalid or expired/);
  await assert.rejects(auth.loginUser({ email, password: original }), /Invalid email or password/);
  const winner = outcomes[0].status === 'fulfilled' ? 'new-password-one' : 'new-password-two';
  await auth.loginUser({ email, password: winner });
  const req = { headers: { authorization: `Bearer ${registration.token}` } };
  const res = {
    status(code) { this.statusCode = code; return this; },
    json() { return this; }
  };
  let authorized = false;
  await auth.requireAuth(req, res, () => { authorized = true; });
  assert.equal(authorized, false);
  assert.equal(res.statusCode, 401);

  const legacyPassword = 'é'.repeat(36) + 'legacy-suffix';
  const legacyHash = await bcrypt.hash(legacyPassword, 4);
  await database.query(
    'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3)',
    ['Legacy User', 'legacy-reset@example.test', legacyHash]
  );
  const legacySession = await auth.loginUser({ email: 'legacy-reset@example.test', password: legacyPassword });
  assert.equal(
    (await database.query('SELECT password_hash FROM users WHERE email = $1', ['legacy-reset@example.test'])).rows[0].password_hash,
    legacyHash
  );
  await auth.requestPasswordReset({ email: 'legacy-reset@example.test' });
  const nextPassword = '密'.repeat(40);
  await auth.resetPassword({ token: deliveries.at(-1).token, newPassword: nextPassword });
  assert.match(
    (await database.query('SELECT password_hash FROM users WHERE email = $1', ['legacy-reset@example.test'])).rows[0].password_hash,
    /^scrypt-v1\$/
  );
  await assert.rejects(auth.loginUser({ email: 'legacy-reset@example.test', password: legacyPassword }), /Invalid email or password/);
  await auth.loginUser({ email: 'legacy-reset@example.test', password: nextPassword });
  const legacyResponse = { status(code) { this.statusCode = code; return this; }, json() { return this; } };
  await auth.requireAuth({ headers: { authorization: `Bearer ${legacySession.token}` } }, legacyResponse, () => {
    assert.fail('Reset must revoke the legacy session');
  });
  assert.equal(legacyResponse.statusCode, 401);

  await auth.requestPasswordReset({ email: 'legacy-reset@example.test' });
  const pendingToken = deliveries.at(-1).token;
  await auth.changePassword(legacySession.user.id, 1, {
    currentPassword: nextPassword, newPassword: 'changed-password'
  });
  await assert.rejects(auth.resetPassword({ token: pendingToken, newPassword: 'another-password' }), /Invalid or expired/);
  await auth.loginUser({ email: 'legacy-reset@example.test', password: 'changed-password' });

  const rateLimitPath = require.resolve('../src/auth-rate-limit');
  let createAuthRateLimits;
  try {
    Module._load = function(request, parent, isMain) {
      if (request === './db' && parent?.filename === rateLimitPath) return {};
      return originalLoad.call(this, request, parent, isMain);
    };
    ({ createAuthRateLimits } = require(rateLimitPath));
  } finally {
    Module._load = originalLoad;
  }
  const limits = createAuthRateLimits(database);
  for (const address of ['legacy-reset@example.test', 'missing@example.test']) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const response = {
        set() { return this; },
        status(code) { this.statusCode = code; return this; },
        json() { return this; }
      };
      let proceeded = false;
      await limits.resetRequest({ ip: '127.0.0.1', body: { email: address } }, response, () => {
        proceeded = true;
      });
      assert.equal(proceeded, attempt < 3);
      if (attempt === 3) assert.equal(response.statusCode, 429);
    }
  }
});
