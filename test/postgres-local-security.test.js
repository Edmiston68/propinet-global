const assert = require('node:assert/strict');
const path = require('node:path');
const { once } = require('node:events');
const { Worker } = require('node:worker_threads');
const { test } = require('node:test');
const {
  convertSchemaStatement,
  convertSql,
  executeTransaction,
  prepareSchemaStatements,
  validateLocalConnection
} = require('../src/postgres-local-db');
const {
  isDevelopmentEnvironment,
  validateAdminBootstrapEnvironment
} = require('../src/runtime-environment');

const developmentEnvironment = (overrides = {}) => ({
  NODE_ENV: 'development',
  HOST: '127.0.0.1',
  PROPINET_LOCAL_DEVELOPMENT: 'true',
  LOCAL_POSTGRES_ENABLED: 'true',
  LOCAL_POSTGRES_DATABASE: 'propinet_test_local',
  LOCAL_POSTGRES_SCHEMA: 'propinet_test_security',
  ...overrides
});

const accepts = (connectionString, environment = developmentEnvironment()) => {
  assert.doesNotThrow(() => validateLocalConnection(connectionString, environment));
};

const rejects = (
  connectionString,
  environment = developmentEnvironment(),
  message = /loopback host/
) => {
  assert.throws(() => validateLocalConnection(connectionString, environment), message);
};

test('local PostgreSQL validation accepts loopback URL hosts', () => {
  accepts('postgres://localhost:5432/propinet_test_local');
  accepts('postgresql://127.0.0.1:5432/propinet_test_local');
  accepts('postgresql://127.0.0.2:5432/propinet_test_local');
  accepts('postgresql://127.255.255.255:5432/propinet_test_local');
  accepts('postgres://[::1]:5432/propinet_test_local');
  accepts('postgres://[0:0:0:0:0:0:0:1]:5432/propinet_test_local');
});

test('local PostgreSQL validation rejects remote URL hosts', () => {
  rejects('postgres://db.example.test:5432/propinet_test_local');
  rejects('postgres://192.0.2.10:5432/propinet_test_local');
  rejects('postgres://[2001:db8::1]:5432/propinet_test_local');
  rejects('postgres://localhost.example.test:5432/propinet_test_local');
});

test('local PostgreSQL validation checks the effective node-postgres host', () => {
  rejects('postgres://localhost:5432/propinet_test_local?host=db.example.test');
  rejects('postgres://localhost:5432/propinet_test_local?host=127.0.0.1&host=db.example.test');
  rejects('postgres://localhost:5432/propinet_test_local?host=127.0.0.1,db.example.test');
  accepts('postgres://db.example.test/propinet_test_local?host=127.0.0.1');
  accepts('postgres://localhost:5432/propinet_test_local?host=db.example.test&host=127.0.0.2');
});

test('local PostgreSQL validation honors PGHOST only when the URL has no effective host', () => {
  rejects(
    'postgres:///propinet_test_local',
    developmentEnvironment({ PGHOST: 'db.example.test' })
  );
  accepts('postgres://localhost:5432/propinet_test_local', developmentEnvironment({
    PGHOST: 'db.example.test'
  }));
});

test('local PostgreSQL requires explicit development opt-in and dedicated matching names', () => {
  const connectionString = 'postgres://localhost/propinet_test_local';
  rejects(connectionString, developmentEnvironment({
    PROPINET_LOCAL_DEVELOPMENT: undefined
  }), /explicit development/);
  rejects(connectionString, developmentEnvironment({ NODE_ENV: 'production' }), /explicit development/);
  rejects(connectionString, developmentEnvironment({ NODE_ENV: undefined }), /explicit development/);
  rejects(connectionString, developmentEnvironment({ NETLIFY: 'true' }), /explicit development/);
  rejects(connectionString, developmentEnvironment({ LOCAL_POSTGRES_ENABLED: 'false' }), /opt in/);
  rejects(connectionString, developmentEnvironment({ LOCAL_POSTGRES_DATABASE: 'propinet' }), /LOCAL_POSTGRES_DATABASE/);
  rejects(connectionString, developmentEnvironment({ LOCAL_POSTGRES_SCHEMA: '' }), /LOCAL_POSTGRES_SCHEMA/);
  rejects(connectionString, developmentEnvironment({ LOCAL_POSTGRES_DATABASE: 'propinet_test_other' }), /must match/);
  rejects(
    'postgres://localhost/propinet_test_local?database=propinet_test_other',
    developmentEnvironment(),
    /database query parameters must match/
  );
  rejects(
    'postgres://localhost/propinet_test_local?dbname=propinet_test_other',
    developmentEnvironment(),
    /database query parameters must match/
  );
  rejects(
    connectionString,
    developmentEnvironment({ PGDATABASE: 'propinet_test_other' }),
    /PGDATABASE conflicts/
  );
  rejects('postgres://localhost/', developmentEnvironment(), /explicitly name/);
  accepts(connectionString);
});

test('non-development runtimes do not use administrator bootstrap defaults', () => {
  assert.equal(isDevelopmentEnvironment({ NODE_ENV: 'development' }), false);
  assert.equal(isDevelopmentEnvironment(developmentEnvironment()), true);
  assert.equal(isDevelopmentEnvironment({ NODE_ENV: 'development', RENDER: 'true' }), false);
  assert.throws(
    () => validateAdminBootstrapEnvironment({}),
    /Non-development environments require ADMIN_EMAIL/
  );
  assert.throws(
    () => validateAdminBootstrapEnvironment({
      NODE_ENV: 'production',
      ADMIN_EMAIL: 'admin@propinet.global',
      ADMIN_PASSWORD: 'Admin@1234'
    }),
    /development default/
  );
  assert.throws(
    () => validateAdminBootstrapEnvironment({
      NODE_ENV: 'production',
      ADMIN_EMAIL: 'admin@your-domain.com',
      ADMIN_PASSWORD: 'replace-with-a-unique-admin-password-at-least-12-characters'
    }),
    /development default/
  );
  assert.equal(validateAdminBootstrapEnvironment({
    NODE_ENV: 'production',
    ADMIN_EMAIL: 'admin@propinet.global',
    ADMIN_PASSWORD: 'production-password-long-enough'
  }), true);
  assert.equal(validateAdminBootstrapEnvironment(developmentEnvironment()), false);
});

test('PostgreSQL schema initialization creates dependent tables before foreign keys', () => {
  const statements = prepareSchemaStatements([
    `CREATE TABLE ad_campaigns (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
    );`,
    `CREATE TABLE users (
      id INTEGER PRIMARY KEY
    );`,
    'CREATE INDEX ad_campaigns_user ON ad_campaigns (user_id);'
  ]);

  assert.match(statements[0], /^CREATE TABLE ad_campaigns/i);
  assert.match(statements[1], /^CREATE TABLE users/i);
  assert.doesNotMatch(statements[0], /FOREIGN KEY/i);
  assert.match(statements[2], /^CREATE INDEX ad_campaigns_user/i);
  assert.match(
    statements[3],
    /^ALTER TABLE ad_campaigns DROP CONSTRAINT IF EXISTS ad_campaigns_fk_1, ADD CONSTRAINT ad_campaigns_fk_1 FOREIGN KEY \(user_id\) REFERENCES users\(id\) ON DELETE RESTRICT;$/i
  );
});

test('PostgreSQL schema initialization defers circular foreign keys until all tables exist', () => {
  const statements = prepareSchemaStatements([
    `CREATE TABLE first_member (
      id INTEGER PRIMARY KEY,
      second_id INTEGER,
      FOREIGN KEY (second_id) REFERENCES second_member(id)
    );`,
    `CREATE TABLE second_member (
      id INTEGER PRIMARY KEY,
      first_id INTEGER,
      FOREIGN KEY (first_id) REFERENCES first_member(id)
    );`
  ]);

  assert.equal(statements.length, 4);
  assert.match(statements[0], /^CREATE TABLE first_member/i);
  assert.match(statements[1], /^CREATE TABLE second_member/i);
  assert.doesNotMatch(statements[0], /FOREIGN KEY/i);
  assert.doesNotMatch(statements[1], /FOREIGN KEY/i);
  assert.match(statements[2], /ALTER TABLE first_member DROP CONSTRAINT IF EXISTS .* ADD CONSTRAINT .* REFERENCES second_member\(id\)/i);
  assert.match(statements[3], /ALTER TABLE second_member DROP CONSTRAINT IF EXISTS .* ADD CONSTRAINT .* REFERENCES first_member\(id\)/i);
});

test('PostgreSQL schema initialization defers inline references without removing column constraints', () => {
  const statements = prepareSchemaStatements([
    `CREATE TABLE inline_first (
      id INTEGER PRIMARY KEY,
      second_id INTEGER CONSTRAINT first_ref REFERENCES inline_second(id)
        ON DELETE SET NULL ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED CHECK (second_id > 0),
      label TEXT DEFAULT 'REFERENCES inline_second(id)'
    )`,
    `CREATE TABLE inline_second (
      id INTEGER PRIMARY KEY,
      first_id INTEGER REFERENCES inline_first(id) NOT NULL
    )`
  ]);
  assert.equal(statements.length, 4);
  assert.match(statements[0], /second_id INTEGER\s+CHECK \(second_id > 0\)/);
  assert.match(statements[0], /DEFAULT 'REFERENCES inline_second\(id\)'/);
  assert.match(statements[1], /first_id INTEGER\s+NOT NULL/);
  assert.match(statements[2], /CONSTRAINT first_ref FOREIGN KEY \(second_id\) REFERENCES inline_second\(id\)\s+ON DELETE SET NULL ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED/);
  assert.match(statements[3], /FOREIGN KEY \(first_id\) REFERENCES inline_first\(id\)/);
});

test('inline reference parsing rejects unsupported reference options', () => {
  assert.throws(
    () => prepareSchemaStatements(['CREATE TABLE child (parent_id INTEGER REFERENCES parent(id) ON DELETE INVALID)']),
    /Unsupported inline REFERENCES option/
  );
});

test('schema splitting ignores references and separators inside comments', () => {
  const statements = prepareSchemaStatements([
    `CREATE TABLE child (
      id INTEGER PRIMARY KEY,
      parent_id INTEGER /* REFERENCES ignored(id), */ REFERENCES parent(id),
      /* comma, before table constraint */ FOREIGN KEY (id) REFERENCES parent(id)
    )`,
    'CREATE TABLE parent (id INTEGER PRIMARY KEY)'
  ]);
  assert.equal(statements.length, 4);
  assert.match(statements[2], /FOREIGN KEY \(parent_id\) REFERENCES parent\(id\)/);
  assert.match(statements[3], /FOREIGN KEY \(id\) REFERENCES parent\(id\)/);
  const named = prepareSchemaStatements([
    'CREATE TABLE child (parent_id INTEGER, CONSTRAINT /* comment */ named FOREIGN KEY (parent_id) REFERENCES parent(id))'
  ]);
  assert.match(named[1], /ADD CONSTRAINT named FOREIGN KEY/);
});

test('schema splitting treats backslashes as literal characters in SQLite strings', () => {
  const statements = prepareSchemaStatements([
    "CREATE TABLE child (value TEXT DEFAULT '\\', parent_id INTEGER REFERENCES parent(id))"
  ]);
  assert.equal(statements.length, 2);
  assert.match(statements[0], /DEFAULT '\\'/);
  assert.match(statements[1], /REFERENCES parent\(id\)/);
});

test('SQLite quoted identifiers and comments inside inline references are preserved', () => {
  const statements = prepareSchemaStatements([
    'CREATE TABLE [Child, one] ([id] INTEGER PRIMARY KEY, `parent``id` INTEGER CONSTRAINT [named ref] REFERENCES /* target */ [Parent] ([id]) ON /* action */ DELETE SET /* value */ NULL DEFERRABLE /* mode */ INITIALLY DEFERRED)',
    'CREATE TABLE `Parent` (`id` INTEGER PRIMARY KEY, [child] INTEGER REFERENCES [Child, one]([id]))'
  ]);
  assert.equal(statements.length, 4);
  assert.match(statements[0], /^CREATE TABLE "Child, one"/);
  assert.match(statements[2], /ALTER TABLE "Child, one" DROP CONSTRAINT IF EXISTS "named ref"/);
  assert.match(statements[2], /FOREIGN KEY \("parent`id"\) REFERENCES \/\* target \*\/ "Parent" \("id"\)/);
  assert.match(statements[2], /ON \/\* action \*\/ DELETE SET \/\* value \*\/ NULL/);
  assert.match(statements[3], /ALTER TABLE "Parent".*REFERENCES "Child, one"\("id"\)/);
});

test('schema-qualified foreign-key targets and unsupported table definitions fail closed', () => {
  for (const statement of [
    'CREATE TABLE child (parent_id INTEGER REFERENCES other.parent(id))',
    'CREATE TABLE child (parent_id INTEGER, FOREIGN KEY (parent_id) REFERENCES other.parent(id))',
    'CREATE TABLE other.child (id INTEGER)',
    '/* leading comment */ CREATE TABLE child (id INTEGER REFERENCES parent(id))',
    'CREATE TEMP TABLE child (id INTEGER REFERENCES parent(id))'
  ]) {
    assert.throws(() => prepareSchemaStatements([statement]), /Unsupported/);
  }
});

test('duplicate and overlong foreign-key names are rejected', () => {
  assert.throws(() => prepareSchemaStatements([
    'CREATE TABLE child (a INTEGER CONSTRAINT same REFERENCES parent(id), b INTEGER CONSTRAINT same REFERENCES parent(id))'
  ]), /Duplicate PostgreSQL foreign key constraint/);
  assert.throws(() => prepareSchemaStatements([
    `CREATE TABLE child (a INTEGER CONSTRAINT "${'x'.repeat(64)}" REFERENCES parent(id))`
  ]), /constraint identifier exceeds 63 bytes/);
});

test('foreign-key MATCH clauses retain SQLite MATCH SIMPLE semantics', () => {
  const statements = prepareSchemaStatements([
    'CREATE TABLE child (a INTEGER REFERENCES parent(id) MATCH custom_name ON DELETE CASCADE, b INTEGER, FOREIGN KEY (a, b) REFERENCES composite_parent(a, b) MATCH FULL)'
  ]);
  assert.match(statements[1], /REFERENCES parent\(id\)\s+ON DELETE CASCADE/);
  assert.doesNotMatch(statements[1], /\bMATCH\b/);
  assert.doesNotMatch(statements[2], /\bMATCH\b/);
});

test('schema conversion leaves strings and comments unchanged', () => {
  const statement = "CREATE TABLE example (value TEXT DEFAULT 'window_started_at INTEGER created_at TEXT INTEGER PRIMARY KEY AUTOINCREMENT datetime(1) ?', /* created_at TEXT */ created_at TEXT)";
  const converted = convertSchemaStatement(statement);
  assert.match(converted, /DEFAULT 'window_started_at INTEGER created_at TEXT INTEGER PRIMARY KEY AUTOINCREMENT datetime\(1\) \?'/);
  assert.match(converted, /\/\* created_at TEXT \*\/ created_at TIMESTAMPTZ/);
});

test('schema conversion does not duplicate existing IF NOT EXISTS clauses', () => {
  for (const statement of [
    'CREATE TABLE IF NOT EXISTS example (id INTEGER)',
    'CREATE INDEX IF NOT EXISTS example_idx ON example (id)',
    'CREATE UNIQUE INDEX IF NOT EXISTS example_unique ON example (id)'
  ]) {
    assert.equal(convertSchemaStatement(statement), statement);
  }
});

test('PostgreSQL schema conversion preserves millisecond rate-limit timestamps', () => {
  const statement = convertSchemaStatement(`
    CREATE TABLE auth_rate_limits (
      bucket_key TEXT PRIMARY KEY,
      window_started_at INTEGER NOT NULL
    );
  `);

  assert.match(statement, /window_started_at BIGINT NOT NULL/i);
  const quoted = convertSchemaStatement('CREATE TABLE example ("window_started_at" INTEGER, "created_at" TEXT)');
  assert.match(quoted, /"window_started_at" BIGINT/);
  assert.match(quoted, /"created_at" TIMESTAMPTZ/);
});

test('PostgreSQL listing sort evaluates the premium plan expression rather than its alias', () => {
  const sql = `
    SELECT l.*, (SELECT p.display_name FROM subscriptions s
      JOIN monetization_plans p ON p.plan_key = s.plan_key
      WHERE s.user_id = l.owner_id AND datetime(s.ends_at) > CURRENT_TIMESTAMP
      ORDER BY datetime(s.ends_at) DESC LIMIT 1) AS premium_plan
    FROM listings l WHERE l.status = 'active'
    ORDER BY l.is_featured DESC, CASE WHEN premium_plan IS NOT NULL THEN 1 ELSE 0 END DESC,
      l.created_at DESC
  `;
  const converted = convertSql(sql, 'all');

  assert.match(converted, /AS premium_plan/i);
  assert.match(converted, /CASE WHEN \(SELECT p\.display_name FROM subscriptions s/i);
  assert.doesNotMatch(converted, /CASE WHEN premium_plan IS NOT NULL/i);
  assert.match(converted, /END DESC,\s*l\.created_at DESC/i);
  assert.equal((converted.match(/SELECT p\.display_name FROM subscriptions s/gi) || []).length, 2);
});

test('unsupported SQLite INSERT OR IGNORE fails explicitly without altering string literals', () => {
  assert.throws(
    () => convertSql('INSERT OR IGNORE INTO example (id) VALUES (?)', 'run'),
    /INSERT OR IGNORE is not supported/
  );
  assert.equal(convertSql("SELECT 'INSERT OR IGNORE INTO example'", 'get'),
    "SELECT 'INSERT OR IGNORE INTO example'");
});

const workerEnvironment = (overrides = {}) => ({
  NODE_ENV: 'development',
  HOST: '127.0.0.1',
  PROPINET_LOCAL_DEVELOPMENT: 'true',
  LOCAL_POSTGRES_ENABLED: 'true',
  LOCAL_POSTGRES_DATABASE: 'propinet_test_worker',
  LOCAL_POSTGRES_SCHEMA: 'propinet_test_worker_schema',
  ...overrides
});

const WORKER_EXIT_TIMEOUT_MS = 2000;

const withWorkerTimeout = (promise, message) => {
  let timeout;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(message)), WORKER_EXIT_TIMEOUT_MS);
    })
  ]).finally(() => clearTimeout(timeout));
};

const mockedWorkerBootstrap = `
  const Module = require('node:module');
  const { parentPort } = require('node:worker_threads');
  const postgres = require('pg');
  class MockClient extends postgres.Client {
    async connect() {
      parentPort.postMessage({ type: 'connect' });
    }

    async query(sql) {
      parentPort.postMessage({ type: 'query', sql });
      return { rows: [], rowCount: 0 };
    }

    async end() {
      parentPort.postMessage({ type: 'end' });
    }
  }
  const load = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === 'pg') return { ...postgres, Client: MockClient };
    return load.call(this, request, parent, isMain);
  };
  require(${JSON.stringify(path.join(__dirname, '../src/postgres-local-worker.js'))});
`;

const startMockedWorker = (t, {
  connectionString = 'postgres://localhost:5432/propinet_test_worker',
  database = 'propinet_test_worker',
  schema = 'propinet_test_worker_schema',
  environment = workerEnvironment()
} = {}) => {
  const sharedBuffer = new SharedArrayBuffer(16 * 1024 * 1024);
  const control = new Int32Array(sharedBuffer, 0, 4);
  const messages = [];
  const worker = new Worker(mockedWorkerBootstrap, {
    eval: true,
    env: environment,
    workerData: { connectionString, database, schema, sharedBuffer }
  });
  const onMessage = message => messages.push(message);
  worker.on('message', onMessage);
  const state = { worker, control, messages, sharedBuffer, exited: once(worker, 'exit') };
  t.after(async () => {
    try {
      if (worker.threadId !== -1) {
        await withWorkerTimeout(
          worker.terminate(),
          'Timed out terminating mocked PostgreSQL worker.'
        );
      }
    } finally {
      worker.off('message', onMessage);
    }
  });
  return state;
};

const waitForMockedWorkerExit = state => withWorkerTimeout(
  state.exited,
  'Timed out waiting for mocked PostgreSQL worker to exit.'
);

const waitForMockedWorkerMessages = async (workerState, count) => {
  const { worker, messages } = workerState;
  if (messages.length >= count) return;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      worker.off('message', onMessage);
      reject(new Error('Timed out waiting for mocked PostgreSQL worker messages.'));
    }, 2000);
    const onMessage = () => {
      if (messages.length < count) return;
      clearTimeout(timeout);
      worker.off('message', onMessage);
      resolve();
    };
    worker.on('message', onMessage);
  });
};

const workerResponse = ({ control, sharedBuffer }) => (
  JSON.parse(Buffer.from(sharedBuffer, 16, Atomics.load(control, 2)).toString('utf8'))
);

const createTransactionAdapter = (overrides = {}) => {
  const calls = [];
  const adapter = {
    worker: {},
    exec(sql) {
      calls.push(sql);
      if (overrides.exec) overrides.exec(sql, this);
    },
    prepare(sql) {
      return {
        get: () => {
          calls.push(sql);
          if (overrides.get) overrides.get(sql, this);
        }
      };
    },
    close() {
      calls.push('CLOSE');
      this.worker = null;
    }
  };
  return { adapter, calls };
};

test('PostgreSQL transactions roll back after advisory-lock acquisition fails', () => {
  const lockError = new Error('advisory lock failed');
  const { adapter, calls } = createTransactionAdapter({
    get(sql) {
      if (sql.includes('pg_advisory_xact_lock')) throw lockError;
    }
  });

  assert.throws(
    () => executeTransaction(adapter, () => assert.fail('callback must not run'), []),
    error => error === lockError
  );
  assert.deepEqual(calls, [
    'BEGIN',
    'SELECT pg_advisory_xact_lock(20532, 1)',
    'ROLLBACK'
  ]);
  assert.ok(adapter.worker);
});

test('PostgreSQL transactions roll back callback failures and preserve the original error', () => {
  const callbackError = new Error('callback failed');
  const { adapter, calls } = createTransactionAdapter();

  assert.throws(
    () => executeTransaction(adapter, () => { throw callbackError; }, []),
    error => error === callbackError
  );
  assert.deepEqual(calls, [
    'BEGIN',
    'SELECT pg_advisory_xact_lock(20532, 1)',
    'ROLLBACK'
  ]);
  assert.ok(adapter.worker);
});

test('PostgreSQL transactions roll back COMMIT failures and preserve the original error', () => {
  const commitError = new Error('commit failed');
  const { adapter, calls } = createTransactionAdapter({
    exec(sql) {
      if (sql === 'COMMIT') throw commitError;
    }
  });

  assert.throws(
    () => executeTransaction(adapter, () => 'result', []),
    error => error === commitError
  );
  assert.deepEqual(calls, [
    'BEGIN',
    'SELECT pg_advisory_xact_lock(20532, 1)',
    'COMMIT',
    'ROLLBACK'
  ]);
  assert.ok(adapter.worker);
});

test('PostgreSQL transactions close the connection when rollback fails', () => {
  const callbackError = new Error('callback failed');
  const rollbackError = new Error('rollback failed');
  const { adapter, calls } = createTransactionAdapter({
    exec(sql) {
      if (sql === 'ROLLBACK') throw rollbackError;
    }
  });

  assert.throws(
    () => executeTransaction(adapter, () => { throw callbackError; }, []),
    error => error === callbackError
  );
  assert.deepEqual(calls, [
    'BEGIN',
    'SELECT pg_advisory_xact_lock(20532, 1)',
    'ROLLBACK',
    'CLOSE'
  ]);
  assert.equal(adapter.worker, null);
});

test('PostgreSQL transactions preserve the original error when rollback and close fail', () => {
  const callbackError = new Error('callback failed');
  const rollbackError = new Error('rollback failed');
  const { adapter, calls } = createTransactionAdapter({
    exec(sql) {
      if (sql === 'ROLLBACK') throw rollbackError;
    }
  });
  adapter.close = () => {
    calls.push('CLOSE');
    throw new Error('close failed');
  };

  assert.throws(
    () => executeTransaction(adapter, () => { throw callbackError; }, []),
    error => error === callbackError
  );
  assert.deepEqual(calls, [
    'BEGIN',
    'SELECT pg_advisory_xact_lock(20532, 1)',
    'ROLLBACK',
    'CLOSE'
  ]);
  assert.equal(adapter.worker, null);
});

test('PostgreSQL transactions do not roll back when BEGIN fails', () => {
  const beginError = new Error('begin failed');
  const { adapter, calls } = createTransactionAdapter({
    exec(sql) {
      if (sql === 'BEGIN') throw beginError;
    }
  });

  assert.throws(
    () => executeTransaction(adapter, () => assert.fail('callback must not run'), []),
    error => error === beginError
  );
  assert.deepEqual(calls, ['BEGIN']);
  assert.ok(adapter.worker);
});

test('PostgreSQL worker rejects invalid configuration before connecting', async (t) => {
  const invalidConfiguration = startMockedWorker(t, {
    environment: workerEnvironment({ LOCAL_POSTGRES_ENABLED: 'false' })
  });
  await waitForMockedWorkerExit(invalidConfiguration);
  assert.equal(Atomics.load(invalidConfiguration.control, 0), 2);
  assert.match(workerResponse({
    control: invalidConfiguration.control,
    sharedBuffer: invalidConfiguration.sharedBuffer
  }).error.message, /Set LOCAL_POSTGRES_ENABLED=true/);
  assert.equal(invalidConfiguration.messages.some(message => message.type === 'connect'), false);
});

test('PostgreSQL worker rejects production and deployment environments before connecting', async (t) => {
  for (const [name, overrides] of [
    ['production NODE_ENV', { NODE_ENV: 'production' }],
    ['Netlify deployment marker', { NETLIFY: 'true' }]
  ]) {
    await t.test(name, async (t) => {
      const state = startMockedWorker(t, {
        environment: workerEnvironment(overrides)
      });
      await waitForMockedWorkerExit(state);
      assert.equal(Atomics.load(state.control, 0), 2);
      assert.match(workerResponse(state).error.message, /explicit development environment/);
      assert.equal(state.messages.some(message => message.type === 'connect'), false);
    });
  }
});

test('PostgreSQL worker rejects invalid runtime bind hosts before connecting', async (t) => {
  for (const host of ['0.0.0.0', '192.0.2.10']) {
    await t.test(host, async (t) => {
      const state = startMockedWorker(t, {
        environment: workerEnvironment({ HOST: host })
      });
      await waitForMockedWorkerExit(state);
      assert.equal(Atomics.load(state.control, 0), 2);
      assert.match(workerResponse(state).error.message, /explicit development environment/);
      assert.equal(state.messages.some(message => message.type === 'connect'), false);
    });
  }
});

test('PostgreSQL worker rejects remote destinations and invalid host overrides before connecting', async (t) => {
  for (const configuration of [
    {
      name: 'URL host override',
      connectionString: 'postgres://localhost:5432/propinet_test_worker?host=db.example.test'
    },
    {
      name: 'PGHOST fallback',
      connectionString: 'postgres:///propinet_test_worker',
      environment: workerEnvironment({ PGHOST: 'db.example.test' })
    },
    {
      name: 'remote URL destination',
      connectionString: 'postgres://192.0.2.10:5432/propinet_test_worker'
    }
  ]) {
    await t.test(configuration.name, async (t) => {
      const state = startMockedWorker(t, configuration);
      await waitForMockedWorkerExit(state);
      assert.equal(Atomics.load(state.control, 0), 2);
      assert.match(workerResponse({
        control: state.control,
        sharedBuffer: state.sharedBuffer
      }).error.message, /loopback host/);
      assert.equal(state.messages.some(message => message.type === 'connect'), false);
    });
  }
});

test('PostgreSQL worker rejects configuration that disagrees with its validated target', async (t) => {
  for (const target of [
    { database: 'propinet_test_other' },
    { schema: 'propinet_test_other' }
  ]) {
    await t.test(JSON.stringify(target), async (t) => {
      const state = startMockedWorker(t, target);
      await waitForMockedWorkerExit(state);
      assert.equal(Atomics.load(state.control, 0), 2);
      assert.match(workerResponse({
        control: state.control,
        sharedBuffer: state.sharedBuffer
      }).error.message, /does not match its validated database and schema/);
      assert.equal(state.messages.some(message => message.type === 'connect'), false);
    });
  }
});

test('PostgreSQL worker supports loopback development configuration without a database connection', async (t) => {
  const state = startMockedWorker(t);
  try {
    await waitForMockedWorkerMessages(state, 3);
    assert.deepEqual(state.messages.slice(0, 3), [
      { type: 'connect' },
      { type: 'query', sql: 'CREATE SCHEMA IF NOT EXISTS "propinet_test_worker_schema"' },
      { type: 'query', sql: 'SET search_path TO "propinet_test_worker_schema"' }
    ]);

    const deadline = Date.now() + 2000;
    while (Atomics.load(state.control, 0) !== 3 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(Atomics.load(state.control, 0), 3);
  } finally {
    Atomics.store(state.control, 0, -1);
    Atomics.notify(state.control, 0);
    if (state.worker.threadId !== -1) await waitForMockedWorkerExit(state);
  }
  assert.ok(state.messages.some(message => message.type === 'end'));
});
