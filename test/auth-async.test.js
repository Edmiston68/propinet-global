const assert = require('node:assert/strict');
const Module = require('node:module');
const { randomBytes, scryptSync } = require('node:crypto');
const { test } = require('node:test');

process.env.NODE_ENV = 'development';
process.env.PROPINET_LOCAL_DEVELOPMENT = 'true';
process.env.HOST = '127.0.0.1';
process.env.JWT_SECRET = randomBytes(32).toString('hex');

const authPath = require.resolve('../src/auth');
const rateLimitPath = require.resolve('../src/auth-rate-limit');
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (
    request === './db'
    && [authPath, rateLimitPath].includes(parent?.filename)
  ) {
    return { prepare() { throw new Error('Unexpected synchronous database access.'); } };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { AuthError, createAuth } = require('../src/auth');
const { createAuthRateLimits } = require('../src/auth-rate-limit');
const asyncHandler = require('../src/async-handler');
Module._load = originalLoad;

const AsyncSqliteDatabase = require('../src/sqlite-async-database');
const { DatabaseError } = require('../src/database-errors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { comparePassword } = require('../src/password-hash');

const createDatabase = async () => {
  const database = new AsyncSqliteDatabase(':memory:');
  await database.initialize();
  await database.query(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'buyer',
      is_admin INTEGER NOT NULL DEFAULT 0,
      auth_token_version INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await database.query(`
    CREATE TABLE auth_rate_limits (
      bucket_key TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL,
      window_started_at INTEGER NOT NULL
    )
  `);
  await database.query(`
    CREATE TABLE password_reset_tokens (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      auth_token_version INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )
  `);
  return database;
};

const makeResponse = () => ({
  statusCode: 200,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
  set(name, value) {
    this.headers = { ...this.headers, [name]: value };
    return this;
  },
  on(event, listener) {
    if (event === 'finish') this.finish = listener;
    return this;
  }
});

const authorize = async (auth, token) => {
  const req = { headers: { authorization: `Bearer ${token}` } };
  const res = makeResponse();
  let proceeded = false;
  let error;
  await auth.requireAuth(req, res, nextError => {
    if (nextError) error = nextError;
    else proceeded = true;
  });
  return { req, res, proceeded, error };
};

test('shutdown tracking includes authentication and post-response rate-limit persistence', async () => {
  let releaseAuth;
  const auth = createAuth({
    get: () => new Promise(resolve => { releaseAuth = resolve; })
  });
  const token = jwt.sign({ sub: 1 }, process.env.JWT_SECRET);
  const authentication = auth.requireAuth(
    { headers: { authorization: `Bearer ${token}` } },
    makeResponse(),
    () => {}
  );
  let idle = false;
  const authDrain = asyncHandler.waitForIdle().then(() => { idle = true; });
  assert.equal(idle, false);
  releaseAuth({ id: 1, email: 'user@example.test', role: 'buyer', is_admin: 0, auth_token_version: 0 });
  await Promise.all([authentication, authDrain]);
  assert.equal(idle, true);

  let releasePersistence;
  const limits = createAuthRateLimits({
    run: sql => sql.startsWith('DELETE FROM auth_rate_limits WHERE bucket_key')
      ? new Promise(resolve => { releasePersistence = resolve; })
      : Promise.resolve(),
    get: () => Promise.resolve({ attempts: 1 })
  });
  const response = makeResponse();
  await limits.login({ ip: '127.0.0.1', body: { email: 'user@example.test' } }, response, () => {});
  response.statusCode = 200;
  const persistence = response.finish();
  idle = false;
  const rateLimitDrain = asyncHandler.waitForIdle().then(() => { idle = true; });
  assert.equal(idle, false);
  releasePersistence();
  await Promise.all([persistence, rateLimitDrain]);
  assert.equal(idle, true);
});

test('async SQLite authentication registers, logs in, and rejects invalid credentials', async () => {
  const database = await createDatabase();
  try {
    const auth = createAuth(database);
    const result = await auth.registerUser({
      name: 'Test User',
      email: '  USER@example.test ',
      password: 'secure-password',
      role: 'buyer'
    });

    assert.equal(result.user.email, 'user@example.test');
    assert.equal(result.user.role, 'buyer');
    assert.equal(jwt.verify(result.token, process.env.JWT_SECRET).authTokenVersion, 0);
    assert.equal(Object.hasOwn(result.user, 'password_hash'), false);

    const login = await auth.loginUser({
      email: 'USER@example.test',
      password: 'secure-password'
    });
    assert.equal(login.user.id, result.user.id);
    await assert.rejects(
      auth.loginUser({ email: 'user@example.test', password: 'wrong-password' }),
      error => error instanceof AuthError && error.message === 'Invalid email or password.'
    );
    await assert.rejects(
      auth.loginUser({ email: 'missing@example.test', password: 'secure-password' }),
      error => error instanceof AuthError && error.message === 'Invalid email or password.'
    );
  } finally {
    await database.close();
  }
});

test('versioned hashes support long UTF-8 passwords without changing legacy hashes', async () => {
  const database = await createDatabase();
  try {
    const auth = createAuth(database);
    for (const [email, password] of [
      ['ascii@example.test', 'a'.repeat(73)],
      ['unicode@example.test', 'é'.repeat(37)]
    ]) {
      const result = await auth.registerUser({ name: 'Test User', email, password });
      assert.equal((await auth.loginUser({ email, password })).user.id, result.user.id);
      await assert.rejects(auth.loginUser({ email, password: `${password}suffix` }), AuthError);
      assert.match((await database.get('SELECT password_hash FROM users WHERE email = ?', [email])).password_hash, /^scrypt-v1\$/);
    }

    for (const password of ['a'.repeat(1025), 'é'.repeat(513)]) {
      await assert.rejects(
        auth.registerUser({ name: 'Test User', email: 'rejected@example.test', password }),
        error => error instanceof AuthError && /1024 UTF-8 bytes/.test(error.message)
      );
    }
    assert.equal(await database.get('SELECT id FROM users WHERE email = ?', ['rejected@example.test']), undefined);

    const legacyPassword = 'b'.repeat(72) + 'legacy';
    const legacyHash = await bcrypt.hash(legacyPassword, 4);
    await database.run(
      'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
      ['Legacy User', 'legacy@example.test', legacyHash]
    );
    const legacyLogin = await auth.loginUser({ email: 'legacy@example.test', password: legacyPassword });
    assert.equal(legacyLogin.user.email, 'legacy@example.test');
    assert.equal((await database.get('SELECT password_hash FROM users WHERE email = ?', ['legacy@example.test'])).password_hash, legacyHash);
  } finally {
    await database.close();
  }
});

test('pinned scrypt parameters verify hashes produced by the previous default implementation', async () => {
  const salt = randomBytes(16);
  const password = 'existing-密碼'.repeat(10);
  const hash = `scrypt-v1$${salt.toString('hex')}$${scryptSync(password, salt, 64).toString('hex')}`;
  assert.equal(await comparePassword(password, hash), true);
  assert.equal(await comparePassword(`${password}x`, hash), false);
});

test('malformed stored password hashes reject authentication without changing the account', async () => {
  const database = await createDatabase();
  try {
    const auth = createAuth(database);
    for (const hash of ['', 'scrypt-v1$invalid$invalid', '$2b$04$short', 'unknown$hash']) {
      await database.run(
        'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
        ['Test User', 'malformed@example.test', hash]
      );
      await assert.rejects(
        auth.loginUser({ email: 'malformed@example.test', password: 'some-password' }),
        error => error instanceof AuthError && error.message === 'Invalid email or password.'
      );
      assert.equal((await database.get('SELECT password_hash FROM users WHERE email = ?', ['malformed@example.test'])).password_hash, hash);
      await database.run('DELETE FROM users WHERE email = ?', ['malformed@example.test']);
    }
  } finally {
    await database.close();
  }
});

test('legacy passwords migrate only on explicit change and revoke sessions', async () => {
  const database = await createDatabase();
  try {
    const auth = createAuth(database);
    const legacyPassword = 'é'.repeat(36) + 'legacy';
    const legacyHash = await bcrypt.hash(legacyPassword, 4);
    const inserted = await database.run(
      'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
      ['Legacy User', 'change@example.test', legacyHash]
    );
    const login = await auth.loginUser({ email: 'change@example.test', password: legacyPassword });
    const id = inserted.insertId;
    for (const newPassword of ['x'.repeat(1025), 'é'.repeat(513)]) {
      await assert.rejects(auth.changePassword(id, 0, { currentPassword: legacyPassword, newPassword }), /1024 UTF-8 bytes/);
    }
    await assert.rejects(
      auth.changePassword(id, 0, { currentPassword: 'wrong-password', newPassword: 'new-password' }),
      /Current password is incorrect/
    );
    await assert.rejects(
      auth.changePassword(id, 0, { currentPassword: legacyPassword, newPassword: 'é'.repeat(36) }),
      /New password must be different/
    );
    assert.equal((await database.get('SELECT password_hash FROM users WHERE id = ?', [id])).password_hash, legacyHash);
    assert.equal((await authorize(auth, login.token)).proceeded, true);

    const newPassword = 'ñ'.repeat(37);
    await auth.changePassword(id, 0, { currentPassword: legacyPassword, newPassword });
    assert.equal((await authorize(auth, login.token)).res.statusCode, 401);
    await assert.rejects(auth.loginUser({ email: 'change@example.test', password: legacyPassword }), AuthError);
    assert.equal((await auth.loginUser({ email: 'change@example.test', password: newPassword })).user.id, id);
    await assert.rejects(auth.loginUser({ email: 'change@example.test', password: `${newPassword}suffix` }), AuthError);
    assert.match((await database.get('SELECT password_hash FROM users WHERE id = ?', [id])).password_hash, /^scrypt-v1\$/);
  } finally {
    await database.close();
  }
});

test('legacy multibyte prefix behavior remains unchanged until an explicit administrator reset', async () => {
  const database = await createDatabase();
  try {
    let delivery;
    const auth = createAuth(database, { deliverPasswordReset: async value => { delivery = value; } });
    const legacy = 'a'.repeat(71) + 'é' + 'legacy';
    const collision = 'a'.repeat(71) + 'ê' + 'different';
    const hash = await bcrypt.hash(legacy, 4);
    await database.run('INSERT INTO users (name, email, password_hash, is_admin) VALUES (?, ?, ?, ?)',
      ['Administrator', 'admin-reset@example.test', hash, 1]);
    const session = await auth.loginUser({ email: 'admin-reset@example.test', password: collision });
    assert.equal(session.user.isAdmin, true);
    assert.equal((await database.get('SELECT password_hash FROM users WHERE email = ?', ['admin-reset@example.test'])).password_hash, hash);
    await auth.requestPasswordReset({ email: 'admin-reset@example.test' });
    const nextPassword = '新'.repeat(30);
    await auth.resetPassword({ token: delivery.token, newPassword: nextPassword });
    assert.equal((await authorize(auth, session.token)).res.statusCode, 401);
    await assert.rejects(auth.loginUser({ email: 'admin-reset@example.test', password: collision }), AuthError);
    assert.equal((await auth.loginUser({ email: 'admin-reset@example.test', password: nextPassword })).user.isAdmin, true);
  } finally {
    await database.close();
  }
});

test('reset tokens are hashed, expire, are single-use, and revoke sessions atomically', async () => {
  const database = await createDatabase();
  try {
    const deliveries = [];
    const auth = createAuth(database, { deliverPasswordReset: async delivery => deliveries.push(delivery) });
    const legacyHash = await bcrypt.hash('legacy-password', 4);
    await database.run('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
      ['Legacy', 'reset@example.test', legacyHash]);
    const login = await auth.loginUser({ email: 'reset@example.test', password: 'legacy-password' });
    await auth.requestPasswordReset({ email: 'missing@example.test' });
    assert.equal(deliveries.length, 0);
    await auth.requestPasswordReset({ email: 'RESET@example.test' });
    const first = deliveries[0].token;
    const stored = await database.get('SELECT * FROM password_reset_tokens');
    assert.notEqual(stored.token_hash, first);
    assert.match(stored.token_hash, /^[a-f0-9]{64}$/);
    assert.equal((await database.get('SELECT password_hash FROM users WHERE email = ?', ['reset@example.test'])).password_hash, legacyHash);
    await assert.rejects(auth.resetPassword({ token: 'invalid', newPassword: 'new-password' }), /Invalid or expired/);
    await assert.rejects(auth.resetPassword({ token: 'a'.repeat(64), newPassword: 'new-password' }), /Invalid or expired/);
    await database.run('UPDATE password_reset_tokens SET expires_at = ?', [Date.now() - 1]);
    await assert.rejects(auth.resetPassword({ token: first, newPassword: 'new-password' }), /Invalid or expired/);
    assert.equal((await authorize(auth, login.token)).proceeded, true);

    await auth.requestPasswordReset({ email: 'reset@example.test' });
    const token = deliveries[1].token;
    const results = await Promise.allSettled([
      auth.resetPassword({ token, newPassword: 'é'.repeat(50) }),
      auth.resetPassword({ token, newPassword: 'another-password' })
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected').length, 1);
    assert.equal((await authorize(auth, login.token)).res.statusCode, 401);
    const winner = results[0].status === 'fulfilled' ? 'é'.repeat(50) : 'another-password';
    await assert.rejects(auth.loginUser({ email: 'reset@example.test', password: 'legacy-password' }), AuthError);
    await auth.loginUser({ email: 'reset@example.test', password: winner });
    await assert.rejects(auth.resetPassword({ token, newPassword: 'new-password' }), /Invalid or expired/);
    assert.match((await database.get('SELECT password_hash FROM users WHERE email = ?', ['reset@example.test'])).password_hash, /^scrypt-v1\$/);
  } finally {
    await database.close();
  }
});

test('reset rate limits apply equally to unknown and known account identifiers', async () => {
  const database = await createDatabase();
  try {
    const limits = createAuthRateLimits(database);
    const invoke = async (handler, email) => {
      const response = makeResponse();
      let proceeded = false;
      await handler({ ip: '192.0.2.44', body: { email } }, response, () => { proceeded = true; });
      return { proceeded, response };
    };
    for (const email of ['known@example.test', 'unknown@example.test']) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        assert.equal((await invoke(limits.resetRequest, email)).proceeded, true);
      }
      assert.equal((await invoke(limits.resetRequest, email)).response.statusCode, 429);
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal((await invoke(limits.resetAttempt)).proceeded, true);
    }
    assert.equal((await invoke(limits.resetAttempt)).response.statusCode, 429);
    assert.equal((await invoke(limits.resetRequest, 'another@example.test')).proceeded, true);
    assert.equal((await invoke(limits.resetRequest, 'next@example.test')).proceeded, true);
    assert.equal((await invoke(limits.resetRequest, 'last@example.test')).response.statusCode, 429);
  } finally {
    await database.close();
  }
});

test('password changes invalidate outstanding reset tokens', async () => {
  const database = await createDatabase();
  try {
    let delivery;
    const auth = createAuth(database, { deliverPasswordReset: async value => { delivery = value; } });
    const { user } = await auth.registerUser({ name: 'Test', email: 'change-reset@example.test', password: 'original-password' });
    await auth.requestPasswordReset({ email: 'change-reset@example.test' });
    await auth.changePassword(user.id, 0, { currentPassword: 'original-password', newPassword: 'changed-password' });
    await assert.rejects(auth.resetPassword({ token: delivery.token, newPassword: 'another-password' }), /Invalid or expired/);
  } finally {
    await database.close();
  }
});

test('concurrent password changes cannot overwrite each other or a token revocation', async () => {
  const database = await createDatabase();
  try {
    const auth = createAuth(database);
    const { user, token } = await auth.registerUser({
      name: 'Concurrent User', email: 'concurrent@example.test', password: 'original-password'
    });
    const results = await Promise.allSettled([
      auth.changePassword(user.id, 0, { currentPassword: 'original-password', newPassword: 'first-password' }),
      auth.changePassword(user.id, 0, { currentPassword: 'original-password', newPassword: 'second-password' })
    ]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected' && result.reason instanceof AuthError).length, 1);
    assert.equal((await authorize(auth, token)).res.statusCode, 401);
    const winningPassword = results[0].status === 'fulfilled' ? 'first-password' : 'second-password';
    await auth.revokeUserTokens(user.id);
    await assert.rejects(
      auth.changePassword(user.id, 1, { currentPassword: winningPassword, newPassword: 'third-password' }),
      /Account credentials changed/
    );
    assert.equal((await auth.loginUser({ email: 'concurrent@example.test', password: winningPassword })).user.id, user.id);
  } finally {
    await database.close();
  }
});

test('async authentication rejects expired and revoked tokens and reloads current authorization', async () => {
  const database = await createDatabase();
  try {
    const auth = createAuth(database);
    const registration = await auth.registerUser({
      name: 'Member',
      email: 'member@example.test',
      password: 'secure-password'
    });
    const expiredToken = jwt.sign(
      { sub: registration.user.id, authTokenVersion: 0 },
      process.env.JWT_SECRET,
      { expiresIn: -1 }
    );
    assert.equal((await authorize(auth, expiredToken)).res.statusCode, 401);

    await database.query(
      'UPDATE users SET role = ?, is_admin = ? WHERE id = ?',
      ['admin', 1, registration.user.id]
    );
    const current = await authorize(auth, registration.token);
    assert.equal(current.proceeded, true);
    assert.equal(current.req.user.role, 'admin');
    assert.equal(current.req.user.isAdmin, true);

    const adminResponse = makeResponse();
    auth.requireAdmin(current.req, adminResponse, () => {});
    assert.equal(adminResponse.statusCode, 200);

    await database.query(
      'UPDATE users SET auth_token_version = auth_token_version + 1 WHERE id = ?',
      [registration.user.id]
    );
    const revoked = await authorize(auth, registration.token);
    assert.equal(revoked.proceeded, false);
    assert.equal(revoked.res.statusCode, 401);
  } finally {
    await database.close();
  }
});

test('async auth rate limits enforce IP and failed-account windows and reset on success', async () => {
  const database = await createDatabase();
  try {
    const limits = createAuthRateLimits(database);
    const request = { ip: '192.0.2.10', body: { email: 'account@example.test' } };
    const invoke = async (handler, response = makeResponse()) => {
      let proceeded = false;
      let error;
      await handler(request, response, nextError => {
        if (nextError) error = nextError;
        else proceeded = true;
      });
      return { response, proceeded, error };
    };

    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal((await invoke(limits.register)).proceeded, true);
    }
    assert.equal((await invoke(limits.register)).response.statusCode, 429);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { response, proceeded } = await invoke(limits.login);
      assert.equal(proceeded, true);
      response.statusCode = 401;
      await response.finish();
    }
    assert.deepEqual(
      (await database.query('SELECT attempts FROM auth_rate_limits', [])).rows
        .map(row => row.attempts)
        .sort((left, right) => left - right),
      [5, 5, 11]
    );
    assert.equal((await invoke(limits.login)).response.statusCode, 429);

    await database.query('DELETE FROM auth_rate_limits');
    const successfulLogin = await invoke(limits.login);
    successfulLogin.response.statusCode = 200;
    await successfulLogin.response.finish();
    assert.equal((await invoke(limits.login)).proceeded, true);
  } finally {
    await database.close();
  }
});

test('authentication and rate-limit database failures are propagated without credential details', async () => {
  const failure = new DatabaseError('Database operation failed.', { code: '08006' });
  const database = {
    dialect: 'postgres',
    async query() {
      throw failure;
    }
  };
  const auth = createAuth(database);
  await assert.rejects(
    auth.loginUser({ email: 'private@example.test', password: 'private-password' }),
    error => error === failure
  );

  const authResult = await authorize(
    auth,
    auth.signToken({ id: 1, email: 'private@example.test', role: 'buyer', is_admin: 0 })
  );
  assert.equal(authResult.error, failure);
  assert.equal(authResult.res.statusCode, 200);

  const limits = createAuthRateLimits(database);
  const response = makeResponse();
  let nextError;
  await limits.register(
    { ip: '192.0.2.11' },
    response,
    error => { nextError = error; }
  );
  assert.equal(nextError, failure);
  assert.equal(JSON.stringify(response.body || {}).includes('private-password'), false);
});

test('PostgreSQL authentication queries use positional parameters and transactional registration', async () => {
  const queries = [];
  const storedUser = {
    id: 1,
    name: 'Postgres User',
    email: 'pg@example.test',
    role: 'buyer',
    is_admin: false,
    auth_token_version: 0,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z'
  };
  const database = {
    dialect: 'postgres',
    async query(sql, parameters) {
      queries.push({ sql, parameters });
      if (sql.includes('SELECT id FROM users')) return { rows: [] };
      if (sql.includes('SELECT * FROM users')) return { rows: [storedUser] };
      return { rows: [], rowCount: 1 };
    },
    transaction(callback) {
      return callback({ query: this.query.bind(this) });
    }
  };
  const auth = createAuth(database);
  const result = await auth.registerUser({
    name: 'Postgres User',
    email: 'pg@example.test',
    password: 'secure-password'
  });

  assert.equal(result.user.email, storedUser.email);
  assert.equal(queries[0].sql, 'SELECT id FROM users WHERE email = $1');
  assert.equal(queries[0].parameters[0], 'pg@example.test');
  assert.match(queries[1].sql, /VALUES \(\$1, \$2, \$3, \$4\)/);
  assert.equal(queries[1].parameters[0], 'Postgres User');
  assert.equal(queries[1].parameters[1], 'pg@example.test');
  assert.equal(queries[2].sql, 'SELECT * FROM users WHERE email = $1');
});

test('authentication query fallback preserves question marks in PostgreSQL literals and comments', async () => {
  const { query } = require('../src/auth-database');
  let actual;
  const database = {
    dialect: 'postgres',
    query: async (sql, parameters) => {
      actual = { sql, parameters };
      return { rows: [] };
    }
  };
  await query(database, "SELECT '?' AS literal, ? AS value /* ? */", ['value']);
  assert.deepEqual(actual, {
    sql: "SELECT '?' AS literal, $1 AS value /* ? */",
    parameters: ['value']
  });
});
