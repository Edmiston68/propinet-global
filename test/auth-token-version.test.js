const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const Database = require('better-sqlite3');
const { Client } = require('pg');
const { test } = require('node:test');
const createLocalPostgresDatabase = require('../src/postgres-local-db');
const {
  migrateSqliteAuthTokenVersion,
  migratePostgresAuthTokenVersion
} = require('../src/auth-token-version-migration');

const userTableSchema = (withTokenVersion) => `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'buyer',
    is_admin INTEGER NOT NULL DEFAULT 0,
    ${withTokenVersion ? 'auth_token_version INTEGER NOT NULL DEFAULT 0,' : ''}
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`;

test('new SQLite user schema defaults authentication token versions to zero', () => {
  const db = new Database(':memory:');
  try {
    db.exec(userTableSchema(true));
    migrateSqliteAuthTokenVersion(db);
    migrateSqliteAuthTokenVersion(db);

    const column = db.pragma('table_info(users)')
      .find(definition => definition.name === 'auth_token_version');
    assert.ok(column);
    assert.equal(column.notnull, 1);
    assert.equal(Number(column.dflt_value), 0);

    db.prepare(`
      INSERT INTO users (name, email, password_hash, role)
      VALUES (?, ?, ?, ?)
    `).run('New User', 'new-user@propinet.test', 'existing-hash', 'buyer');
    assert.equal(
      db.prepare('SELECT auth_token_version FROM users WHERE email = ?')
        .get('new-user@propinet.test').auth_token_version,
      0
    );
  } finally {
    db.close();
  }
});

test('existing SQLite accounts migrate idempotently without changing credentials or privileges', () => {
  const db = new Database(':memory:');
  try {
    db.exec(userTableSchema(false));
    db.prepare(`
      INSERT INTO users (name, email, password_hash, role, is_admin)
      VALUES (?, ?, ?, ?, ?)
    `).run('Existing Admin', 'existing-admin@propinet.test', 'unchanged-hash', 'administrator', 1);

    migrateSqliteAuthTokenVersion(db);
    migrateSqliteAuthTokenVersion(db);

    assert.deepEqual(
      db.prepare(`
        SELECT name, email, password_hash, role, is_admin, auth_token_version
        FROM users WHERE email = ?
      `).get('existing-admin@propinet.test'),
      {
        name: 'Existing Admin',
        email: 'existing-admin@propinet.test',
        password_hash: 'unchanged-hash',
        role: 'administrator',
        is_admin: 1,
        auth_token_version: 0
      }
    );
    db.prepare(`
      INSERT INTO users (name, email, password_hash, role)
      VALUES (?, ?, ?, ?)
    `).run('New User', 'new-user@propinet.test', 'another-hash', 'buyer');
    assert.equal(
      db.prepare('SELECT auth_token_version FROM users WHERE email = ?')
        .get('new-user@propinet.test').auth_token_version,
      0
    );
  } finally {
    db.close();
  }
});

test('JWT version compatibility accepts legacy version zero and isolates invalidation per user', () => {
  const secret = randomBytes(32).toString('hex');
  const script = `
    const Module = require('node:module');
    const jwt = require('jsonwebtoken');
    const authPath = require.resolve('./src/auth');
    const users = new Map([
      [1, { id: 1, email: 'first@propinet.test', role: 'buyer', is_admin: 0, auth_token_version: 0 }],
      [2, { id: 2, email: 'second@propinet.test', role: 'buyer', is_admin: 0, auth_token_version: 0 }]
    ]);
    const mockDb = {
      prepare() {
        return { get: id => users.get(Number(id)) };
      }
    };
    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
      if (request === './db' && parent && parent.filename === authPath) return mockDb;
      return originalLoad.call(this, request, parent, isMain);
    };
    const auth = require(authPath);
    Module._load = originalLoad;
    (async () => {
    const check = async token => {
      const req = { headers: { authorization: 'Bearer ' + token } };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json() {}
      };
      let proceeded = false;
      await auth.requireAuth(req, res, () => { proceeded = true; });
      return { status: res.statusCode, proceeded };
    };
    const secret = process.env.JWT_SECRET;
    const first = users.get(1);
    const second = users.get(2);
    const firstToken = auth.signToken(first);
    const secondToken = auth.signToken(second);
    const legacyToken = jwt.sign({ sub: first.id }, secret, { expiresIn: '1h' });
    const mismatchedToken = jwt.sign(
      { sub: first.id, authTokenVersion: 1 },
      secret,
      { expiresIn: '1h' }
    );
    const legacyResult = await check(legacyToken);
    const mismatchedResult = await check(mismatchedToken);
    first.auth_token_version = 1;
    const invalidatedResult = await check(firstToken);
    const unrelatedResult = await check(secondToken);
    const currentToken = auth.signToken(first);
    const currentResult = await check(currentToken);
    process.stdout.write(JSON.stringify({
      issuedVersion: jwt.decode(firstToken).authTokenVersion,
      legacyClaimMissing: jwt.decode(legacyToken).authTokenVersion === undefined,
      legacyStatus: legacyResult.status,
      legacyProceeded: legacyResult.proceeded,
      mismatchedStatus: mismatchedResult.status,
      invalidatedStatus: invalidatedResult.status,
      unrelatedStatus: unrelatedResult.status,
      currentVersion: jwt.decode(currentToken).authTokenVersion,
      currentStatus: currentResult.status
    }));
  })().catch(error => {
    process.stderr.write(error.stack || String(error));
    process.exitCode = 1;
  });
  `;
  const result = spawnSync(process.execPath, ['-e', script], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      JWT_SECRET: secret
    },
    encoding: 'utf8',
    timeout: 10000
  });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    issuedVersion: 0,
    legacyClaimMissing: true,
    legacyStatus: 200,
    legacyProceeded: true,
    mismatchedStatus: 401,
    invalidatedStatus: 401,
    unrelatedStatus: 200,
    currentVersion: 1,
    currentStatus: 200
  });
});

const postgresUrl = process.env.TEST_POSTGRES_URL;
const postgresDatabase = process.env.TEST_POSTGRES_DATABASE;
const requirePostgresTests = process.env.REQUIRE_POSTGRES_TESTS || '';
if (!['', 'true', 'false'].includes(requirePostgresTests)) {
  throw new Error('REQUIRE_POSTGRES_TESTS must be set to true or false.');
}
if (requirePostgresTests === 'true' && (!postgresUrl || !postgresDatabase)) {
  throw new Error('REQUIRE_POSTGRES_TESTS=true requires TEST_POSTGRES_URL and TEST_POSTGRES_DATABASE.');
}

test('required PostgreSQL mode rejects missing test database configuration', () => {
  const environment = {
    PATH: process.env.PATH,
    REQUIRE_POSTGRES_TESTS: 'true'
  };
  const result = spawnSync(process.execPath, [__filename], {
    cwd: process.cwd(),
    env: environment,
    encoding: 'utf8',
    timeout: 10000
  });

  assert.ifError(result.error);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /REQUIRE_POSTGRES_TESTS=true requires TEST_POSTGRES_URL and TEST_POSTGRES_DATABASE/);
});

const withLocalPostgresEnvironment = (database, schema, callback) => {
  const environment = {
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1',
    LOCAL_POSTGRES_ENABLED: 'true',
    LOCAL_POSTGRES_DATABASE: database,
    LOCAL_POSTGRES_SCHEMA: schema
  };
  const previousValues = Object.fromEntries(
    Object.keys(environment).map(name => [name, process.env[name]])
  );

  try {
    Object.assign(process.env, environment);
    return callback();
  } finally {
    for (const [name, value] of Object.entries(previousValues)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
};

test('local PostgreSQL test environment is restored after adapter initialization fails', () => {
  const names = [
    'NODE_ENV',
    'PROPINET_LOCAL_DEVELOPMENT',
    'HOST',
    'LOCAL_POSTGRES_ENABLED',
    'LOCAL_POSTGRES_DATABASE',
    'LOCAL_POSTGRES_SCHEMA'
  ];
  const previousValues = Object.fromEntries(names.map(name => [name, process.env[name]]));

  try {
    assert.throws(() => withLocalPostgresEnvironment(
      'propinet_test_env',
      'propinet_test_schema',
      () => {
        assert.equal(process.env.LOCAL_POSTGRES_ENABLED, 'true');
        assert.equal(process.env.LOCAL_POSTGRES_DATABASE, 'propinet_test_env');
        assert.equal(process.env.LOCAL_POSTGRES_SCHEMA, 'propinet_test_schema');
        throw new Error('test adapter initialization failure');
      }
    ), /test adapter initialization failure/);

    for (const name of names) {
      assert.equal(process.env[name], previousValues[name]);
    }
  } finally {
    for (const [name, value] of Object.entries(previousValues)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('PostgreSQL new and existing user schemas support repeated token-version migration', {
  skip: (!postgresUrl || !postgresDatabase)
    && 'Set TEST_POSTGRES_URL and TEST_POSTGRES_DATABASE to an isolated loopback test database.'
}, async t => {
  const schemaPrefix = `propinet_test_${process.pid}_`;
  const existingSchema = `${schemaPrefix}${randomUUID().replaceAll('-', '')}`;
  const newSchema = `${schemaPrefix}${randomUUID().replaceAll('-', '')}`;
  const makeConfiguration = schema => withLocalPostgresEnvironment(
    postgresDatabase,
    schema,
    () => createLocalPostgresDatabase.validateLocalConnection(postgresUrl)
  );
  const existingConfiguration = makeConfiguration(existingSchema);
  const newConfiguration = makeConfiguration(newSchema);
  const client = new Client({ connectionString: postgresUrl });
  const databases = [];
  let connected = false;
  t.after(async () => {
    for (const database of databases) database.close();
    if (connected) {
      await client.query(`DROP SCHEMA IF EXISTS "${existingSchema}" CASCADE`);
      await client.query(`DROP SCHEMA IF EXISTS "${newSchema}" CASCADE`);
      await client.end();
    }
  });

  const baseColumns = `
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'buyer',
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  `;

  await client.connect();
  connected = true;
  const oldDatabase = withLocalPostgresEnvironment(
    postgresDatabase,
    existingSchema,
    () => createLocalPostgresDatabase(
      postgresUrl,
      [`CREATE TABLE users (${baseColumns})`],
      existingConfiguration
    )
  );
  databases.push(oldDatabase);
  oldDatabase.prepare(`
    INSERT INTO users (name, email, password_hash, role, is_admin)
    VALUES (?, ?, ?, ?, 1)
  `).run('Existing Admin', 'existing-admin@propinet.test', 'unchanged-hash', 'administrator');
  migratePostgresAuthTokenVersion(oldDatabase);
  migratePostgresAuthTokenVersion(oldDatabase);

  assert.deepEqual(
    oldDatabase.prepare(`
      SELECT name, email, password_hash, role, is_admin, auth_token_version
      FROM users WHERE email = ?
    `).get('existing-admin@propinet.test'),
    {
      name: 'Existing Admin',
      email: 'existing-admin@propinet.test',
      password_hash: 'unchanged-hash',
      role: 'administrator',
      is_admin: 1,
      auth_token_version: 0
    }
  );

  const newDatabase = withLocalPostgresEnvironment(
    postgresDatabase,
    newSchema,
    () => createLocalPostgresDatabase(
      postgresUrl,
      [`CREATE TABLE users (${baseColumns}, auth_token_version INTEGER NOT NULL DEFAULT 0)`],
      newConfiguration
    )
  );
  databases.push(newDatabase);
  migratePostgresAuthTokenVersion(newDatabase);
  migratePostgresAuthTokenVersion(newDatabase);
  newDatabase.prepare(`
    INSERT INTO users (name, email, password_hash, role)
    VALUES (?, ?, ?, ?)
  `).run('New User', 'new-user@propinet.test', 'hash', 'buyer');
  assert.equal(
    newDatabase.prepare('SELECT auth_token_version FROM users WHERE email = ?')
      .get('new-user@propinet.test').auth_token_version,
    0
  );
});
