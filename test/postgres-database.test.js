const assert = require('node:assert/strict');
const tls = require('node:tls');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const createPostgresDatabase = require('../src/postgres-database');
const { DatabaseError } = require('../src/database-errors');
const { assertDatabaseContract, translatePlaceholders } = require('../src/database-contract');

const validEnvironment = (overrides = {}) => ({
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://test-user:test@db.example.test:5432/propinet',
  ...overrides
});

class MockPool extends EventEmitter {
  constructor(options, { connectError, queryError, clientQueryError, clientQuery, queryResult } = {}) {
    super();
    this.options = options;
    this.connectError = connectError;
    this.queryError = queryError;
    this.clientQueryError = clientQueryError;
    this.clientQuery = clientQuery;
    this.queryResult = queryResult || { rows: [{ value: 1 }], rowCount: 1 };
    this.calls = [];
    this.clients = [];
    this.ended = false;
  }

  async connect() {
    this.calls.push({ scope: 'pool', sql: 'CONNECT' });
    if (this.connectError) throw this.connectError;
    const client = {
      query: async (sql, parameters = []) => {
        this.calls.push({ scope: 'client', sql, parameters });
        if (this.clientQueryError) {
          const error = this.clientQueryError(sql);
          if (error) throw error;
        }
        if (this.queryError) throw this.queryError;
        if (this.clientQuery) return this.clientQuery(sql, parameters, this.queryResult);
        return this.queryResult;
      },
      release: (error) => {
        this.calls.push({ scope: 'client', sql: 'RELEASE', error });
      }
    };
    this.clients.push(client);
    return client;
  }

  async query(sql, parameters = []) {
    this.calls.push({ scope: 'pool', sql, parameters });
    if (this.queryError) throw this.queryError;
    return this.queryResult;
  }

  async end() {
    this.ended = true;
  }
}

const makeDatabase = (environment = validEnvironment(), poolOptions = {}, logger = {
  error() {}
}) => {
  let pool;
  class PoolClass extends MockPool {
    constructor(options) {
      super(options, poolOptions);
      pool = this;
    }
  }
  return {
    database: createPostgresDatabase(environment, { PoolClass, logger }),
    get pool() { return pool; }
  };
};

test('valid PostgreSQL configuration enforces verified TLS and bounded pool settings', () => {
  const config = createPostgresDatabase.validatePostgresConfig(validEnvironment({
    DATABASE_URL: 'postgres://dbuser:secret@db.example.test/propinet?sslmode=verify-full',
    DATABASE_POOL_MAX: '12',
    DATABASE_CONNECTION_TIMEOUT_MS: '7000',
    DATABASE_IDLE_TIMEOUT_MS: '45000',
    DATABASE_STATEMENT_TIMEOUT_MS: '30000'
  }));

  assert.deepEqual(config, {
    max: 12,
    connectionTimeoutMillis: 7000,
    idleTimeoutMillis: 45000,
    statement_timeout: 30000,
    ssl: { rejectUnauthorized: true }
  });
  assert.equal(JSON.stringify(config).includes('secret'), false);
  const caConfig = createPostgresDatabase.validatePostgresConfig(validEnvironment({
    DATABASE_SSL_CA: tls.rootCertificates[0]
  }));
  assert.equal(caConfig.ssl.ca, tls.rootCertificates[0]);
  assert.throws(() => createPostgresDatabase.validatePostgresConfig(validEnvironment({
    DATABASE_URL: '******db.example.test/propinet?SSLMODE=disable'
  })));
});

test('invalid PostgreSQL configuration fails before constructing a pool', () => {
  for (const environment of [
    { NODE_ENV: 'production' },
    validEnvironment({ NODE_ENV: 'development' }),
    validEnvironment({ DATABASE_URL: 'not-a-url' }),
    validEnvironment({ DATABASE_URL: 'https://db.example.test/propinet' }),
    validEnvironment({ DATABASE_URL: 'postgres://user:pass@/propinet' }),
    validEnvironment({ DATABASE_URL: 'postgres://user:pass@db.example.test/' }),
    validEnvironment({ DATABASE_URL: 'postgres://user@db.example.test/propinet' }),
    validEnvironment({ DATABASE_URL: 'postgres://user:pass@db.example.test/propinet?sslmode=disable' }),
    validEnvironment({ DATABASE_URL: 'postgres://user:pass@db.example.test/propinet?sslmode=prefer' }),
    validEnvironment({ DATABASE_URL: 'postgres://user:pass@db.example.test/propinet?sslrootcert=secret' }),
    validEnvironment({ DATABASE_POOL_MAX: '0' }),
    validEnvironment({ DATABASE_POOL_MAX: '51' }),
    validEnvironment({ DATABASE_CONNECTION_TIMEOUT_MS: '5 seconds' }),
    validEnvironment({ DATABASE_SSL_CA: 'not a PEM certificate' })
  ]) {
    assert.throws(() => createPostgresDatabase.validatePostgresConfig(environment));
  }
});

test('missing production DATABASE_URL fails before pool initialization', () => {
  let poolConstructed = false;
  class PoolClass extends MockPool {
    constructor(options) {
      super(options);
      poolConstructed = true;
    }
  }

  assert.throws(
    () => createPostgresDatabase({ NODE_ENV: 'production' }, { PoolClass }),
    /requires DATABASE_URL/
  );
  assert.equal(poolConstructed, false);
});

test('pool initializes, verifies the connection, and reports readiness', async () => {
  const { database, pool } = makeDatabase(validEnvironment({
    DATABASE_URL: `${validEnvironment().DATABASE_URL}?sslmode=verify-full`
  }));
  assert.equal(assertDatabaseContract(database), database);
  assert.equal(database.isReady(), false);
  await database.initialize();

  assert.equal(database.isReady(), true);
  assert.deepEqual(pool.calls.map(call => call.sql), ['CONNECT', 'SELECT 1', 'RELEASE']);
  assert.equal(pool.options.max, 10);
  assert.equal(pool.options.connectionTimeoutMillis, 5000);
  assert.deepEqual(pool.options.ssl, { rejectUnauthorized: true });
  assert.equal(new URL(pool.options.connectionString).searchParams.has('sslmode'), false);

  await database.close();
});

test('PostgreSQL adapter and transaction expose the complete shared async contract', async () => {
  const { database, pool } = makeDatabase();
  await database.initialize();

  pool.queryResult = {
    rows: [{ id: '42', value: 'selected' }],
    rowCount: 1,
    command: 'INSERT'
  };
  assert.deepEqual(await database.get('SELECT ? AS value', ['selected']), {
    id: '42',
    value: 'selected'
  });
  assert.deepEqual(await database.all('SELECT ? AS value', ['selected']), [{
    id: '42',
    value: 'selected'
  }]);
  assert.deepEqual(await database.run('INSERT INTO users (email) VALUES (?) RETURNING id', ['user@example.test']), {
    changes: 1,
    rowCount: 1,
    insertId: 42,
    command: 'INSERT'
  });
  await database.exec('CREATE TABLE one (id INTEGER); CREATE TABLE two (id INTEGER)');

  await database.transaction(async transaction => {
    assert.equal(typeof transaction.get, 'function');
    assert.equal(typeof transaction.all, 'function');
    assert.equal(typeof transaction.run, 'function');
    assert.equal(typeof transaction.exec, 'function');
    await transaction.get('SELECT ? AS value', ['transaction']);
    await transaction.all('SELECT ? AS value', ['transaction']);
    await transaction.run('INSERT INTO users (email) VALUES (?) RETURNING id', ['transaction@example.test']);
    await transaction.exec('CREATE TABLE three (id INTEGER); CREATE TABLE four (id INTEGER)');
  });

  const translatedQueries = pool.calls
    .filter(call => call.sql.includes('SELECT') || call.sql.includes('INSERT'))
    .map(call => call.sql);
  assert.ok(translatedQueries.includes('SELECT $1 AS value'));
  assert.ok(translatedQueries.includes('INSERT INTO users (email) VALUES ($1) RETURNING id'));
  assert.ok(pool.calls.some(call => call.sql === 'CREATE TABLE one (id INTEGER); CREATE TABLE two (id INTEGER)'));
  assert.ok(pool.calls.some(call => call.sql === 'CREATE TABLE three (id INTEGER); CREATE TABLE four (id INTEGER)'));
  await database.close();
});

test('PostgreSQL placeholder translation skips literals, identifiers, comments, and dollar quotes', () => {
  const sql = `SELECT '?' AS literal, "?" AS identifier, ? AS value -- ?
    /* ? /* nested ? */ ? */ , $$?$$ AS body, $tag$?$tag$ AS tagged`;
  assert.equal(translatePlaceholders(sql, 'postgres'), `SELECT '?' AS literal, "?" AS identifier, $1 AS value -- ?
    /* ? /* nested ? */ ? */ , $$?$$ AS body, $tag$?$tag$ AS tagged`);
});

test('queries pass values separately to pg and return the query result', async () => {
  const { database, pool } = makeDatabase();
  await database.initialize();
  const values = ['a value with quotes: \'; DROP TABLE users; --'];
  const result = await database.query('SELECT $1::text AS value', values);

  assert.deepEqual(result, { rows: [{ value: 1 }], rowCount: 1 });
  assert.deepEqual(pool.calls.at(-1), {
    scope: 'pool',
    sql: 'SELECT $1::text AS value',
    parameters: values
  });
  await database.close();
});

test('transaction commits using the same client and releases it', async () => {
  const { database, pool } = makeDatabase();
  await database.initialize();
  const result = await database.transaction(async (transaction) => {
    await transaction.query('INSERT INTO users (email) VALUES ($1)', ['user@example.test']);
    return 'committed';
  });

  assert.equal(result, 'committed');
  const transactionCalls = pool.calls.slice(3);
  assert.deepEqual(transactionCalls.map(call => call.sql), [
    'CONNECT',
    'BEGIN',
    'INSERT INTO users (email) VALUES ($1)',
    'COMMIT',
    'RELEASE'
  ]);
  assert.ok(transactionCalls
    .filter(call => !['CONNECT', 'RELEASE'].includes(call.sql))
    .every(call => call.scope === 'client'));
  await database.close();
});

test('transaction waits for unawaited queries before committing', async () => {
  let markQueryStarted;
  const queryStarted = new Promise(resolve => {
    markQueryStarted = resolve;
  });
  let releaseQuery;
  const queryGate = new Promise(resolve => {
    releaseQuery = resolve;
  });
  const { database, pool } = makeDatabase(validEnvironment(), {
    clientQuery: async sql => {
      if (sql === 'SELECT delayed') {
        markQueryStarted();
        await queryGate;
      }
      return pool.queryResult;
    }
  });
  await database.initialize();

  const transactionPromise = database.transaction(transaction => {
    transaction.query('SELECT delayed');
    return 'committed';
  });
  await queryStarted;
  assert.equal(pool.calls.some(call => call.sql === 'COMMIT'), false);

  releaseQuery();
  assert.equal(await transactionPromise, 'committed');
  assert.ok(pool.calls.findIndex(call => call.sql === 'SELECT delayed')
    < pool.calls.findIndex(call => call.sql === 'COMMIT'));
  await database.close();
});

test('transaction waits for unawaited exec operations before committing', async () => {
  let markOperationStarted;
  const operationStarted = new Promise(resolve => {
    markOperationStarted = resolve;
  });
  let releaseOperation;
  const operationGate = new Promise(resolve => {
    releaseOperation = resolve;
  });
  const { database, pool } = makeDatabase(validEnvironment(), {
    clientQuery: async sql => {
      if (sql === 'CREATE TABLE delayed_exec (id INTEGER)') {
        markOperationStarted();
        await operationGate;
      }
      return pool.queryResult;
    }
  });
  await database.initialize();

  const transactionPromise = database.transaction(transaction => {
    transaction.exec('CREATE TABLE delayed_exec (id INTEGER)');
  });
  await operationStarted;
  assert.equal(pool.calls.some(call => call.sql === 'COMMIT'), false);

  releaseOperation();
  await transactionPromise;
  assert.ok(pool.calls.findIndex(call => call.sql === 'CREATE TABLE delayed_exec (id INTEGER)')
    < pool.calls.findIndex(call => call.sql === 'COMMIT'));
  await database.close();
});

test('transaction waits for unawaited execScript operations before committing', async () => {
  let markOperationStarted;
  const operationStarted = new Promise(resolve => {
    markOperationStarted = resolve;
  });
  let releaseOperation;
  const operationGate = new Promise(resolve => {
    releaseOperation = resolve;
  });
  const { database, pool } = makeDatabase(validEnvironment(), {
    clientQuery: async sql => {
      if (sql === 'CREATE TABLE delayed_script (id INTEGER)') {
        markOperationStarted();
        await operationGate;
      }
      return pool.queryResult;
    }
  });
  await database.initialize();

  const transactionPromise = database.transaction(transaction => {
    transaction.execScript('CREATE TABLE delayed_script (id INTEGER)');
  });
  await operationStarted;
  assert.equal(pool.calls.some(call => call.sql === 'COMMIT'), false);

  releaseOperation();
  await transactionPromise;
  assert.ok(pool.calls.findIndex(call => call.sql === 'CREATE TABLE delayed_script (id INTEGER)')
    < pool.calls.findIndex(call => call.sql === 'COMMIT'));
  await database.close();
});

test('transaction rolls back when an unawaited query fails', async () => {
  const { database, pool } = makeDatabase(validEnvironment(), {
    clientQuery: async sql => {
      if (sql === 'SELECT rejected') throw new Error('in-flight query failed');
      return pool.queryResult;
    }
  });
  await database.initialize();

  await assert.rejects(
    database.transaction(transaction => {
      transaction.get('SELECT rejected');
    }),
    error => {
      assert.equal(error.message, 'PostgreSQL query failed.');
      return true;
    }
  );
  assert.deepEqual(pool.calls.slice(-4).map(call => call.sql), [
    'BEGIN',
    'SELECT rejected',
    'ROLLBACK',
    'RELEASE'
  ]);
  await database.close();
});

test('multiple unawaited transaction-operation failures are preserved and roll back once', async () => {
  const firstFailure = new Error('first query failed');
  const secondFailure = new Error('second query failed');
  const { database, pool } = makeDatabase(validEnvironment(), {
    clientQuery: async sql => {
      if (sql === 'SELECT first_failure') throw firstFailure;
      if (sql === 'SELECT second_failure') throw secondFailure;
      return pool.queryResult;
    }
  });
  await database.initialize();

  await assert.rejects(
    database.transaction(transaction => {
      transaction.query('SELECT first_failure');
      transaction.execScript('SELECT second_failure');
    }),
    error => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors.length, 2);
      assert.notEqual(error.errors[0], error.errors[1]);
      assert.ok(error.errors.every(item => item.message === 'PostgreSQL query failed.'));
      return true;
    }
  );
  assert.deepEqual(pool.calls.slice(-5).map(call => call.sql), [
    'BEGIN',
    'SELECT first_failure',
    'SELECT second_failure',
    'ROLLBACK',
    'RELEASE'
  ]);
  assert.equal(pool.calls.filter(call => call.sql === 'ROLLBACK').length, 1);
  assert.equal(pool.calls.some(call => call.sql === 'COMMIT'), false);
  await database.close();
});

test('transaction rejects query attempts made while COMMIT is in flight', async () => {
  let markCommitStarted;
  const commitStarted = new Promise(resolve => {
    markCommitStarted = resolve;
  });
  let releaseCommit;
  const commitGate = new Promise(resolve => {
    releaseCommit = resolve;
  });
  const { database, pool } = makeDatabase(validEnvironment(), {
    clientQuery: async sql => {
      if (sql === 'COMMIT') {
        markCommitStarted();
        await commitGate;
      }
      return pool.queryResult;
    }
  });
  await database.initialize();

  let transactionHandle;
  const transactionPromise = database.transaction(transaction => {
    transactionHandle = transaction;
  });
  await commitStarted;
  const callsBeforeLateQuery = pool.calls.length;
  await assert.rejects(
    transactionHandle.query('SELECT during_commit'),
    /PostgreSQL transaction is no longer active/
  );
  assert.equal(pool.calls.length, callsBeforeLateQuery);

  releaseCommit();
  await transactionPromise;
  await database.close();
});

test('transaction rejects query attempts made while ROLLBACK is in flight', async () => {
  let markRollbackStarted;
  const rollbackStarted = new Promise(resolve => {
    markRollbackStarted = resolve;
  });
  let releaseRollback;
  const rollbackGate = new Promise(resolve => {
    releaseRollback = resolve;
  });
  const { database, pool } = makeDatabase(validEnvironment(), {
    clientQuery: async sql => {
      if (sql === 'ROLLBACK') {
        markRollbackStarted();
        await rollbackGate;
      }
      return pool.queryResult;
    }
  });
  await database.initialize();

  const callbackError = new Error('force rollback');
  let transactionHandle;
  const transactionOutcome = database.transaction(transaction => {
    transactionHandle = transaction;
    throw callbackError;
  }).then(
    value => ({ value }),
    error => ({ error })
  );
  await rollbackStarted;
  const callsBeforeLateQuery = pool.calls.length;
  await assert.rejects(
    transactionHandle.query('SELECT during_rollback'),
    /PostgreSQL transaction is no longer active/
  );
  assert.equal(pool.calls.length, callsBeforeLateQuery);

  releaseRollback();
  assert.equal((await transactionOutcome).error, callbackError);
  await database.close();
});

test('transaction handles reject use after commit or rollback', async () => {
  const { database, pool } = makeDatabase();
  await database.initialize();

  let committedTransaction;
  await database.transaction(async transaction => {
    committedTransaction = transaction;
  });
  const callsAfterCommit = pool.calls.length;
  await assert.rejects(
    committedTransaction.query('SELECT 1'),
    /PostgreSQL transaction is no longer active/
  );
  await assert.rejects(
    committedTransaction.exec('SELECT 1'),
    /PostgreSQL transaction is no longer active/
  );
  assert.equal(pool.calls.length, callsAfterCommit);

  let rolledBackTransaction;
  await assert.rejects(
    database.transaction(async transaction => {
      rolledBackTransaction = transaction;
      throw new Error('transaction callback failed');
    }),
    /transaction callback failed/
  );
  const callsAfterRollback = pool.calls.length;
  await assert.rejects(
    rolledBackTransaction.query('SELECT 1'),
    /PostgreSQL transaction is no longer active/
  );
  await assert.rejects(
    rolledBackTransaction.exec('SELECT 1'),
    /PostgreSQL transaction is no longer active/
  );
  assert.equal(pool.calls.length, callsAfterRollback);

  await database.close();
});

test('transaction rolls back callback failures and releases its client', async () => {
  const { database, pool } = makeDatabase();
  await database.initialize();
  const callbackError = new Error('business validation failed');

  await assert.rejects(
    database.transaction(async (transaction) => {
      await transaction.query('UPDATE listings SET status = $1 WHERE id = $2', ['active', 4]);
      throw callbackError;
    }),
    error => error === callbackError
  );

  const transactionCalls = pool.calls.slice(3);
  assert.deepEqual(transactionCalls.map(call => call.sql), [
    'CONNECT',
    'BEGIN',
    'UPDATE listings SET status = $1 WHERE id = $2',
    'ROLLBACK',
    'RELEASE'
  ]);
  assert.equal(transactionCalls.at(-1).error, undefined);
  await database.close();
});

test('commit failure is reported as uncertain without retrying the write', async () => {
  const { database, pool } = makeDatabase();
  await database.initialize();
  pool.clientQueryError = sql => sql === 'COMMIT'
    ? Object.assign(new Error('commit response lost'), { code: 'ECONNRESET' })
    : null;

  await assert.rejects(
    database.transaction(transaction => transaction.query(
      'INSERT INTO users (email) VALUES ($1)',
      ['user@example.test']
    )),
    error => {
      assert.equal(error.message, 'PostgreSQL transaction outcome is unknown; do not retry the operation automatically.');
      assert.equal(error.outcomeUnknown, true);
      return true;
    }
  );
  const transactionCalls = pool.calls.slice(3).map(call => call.sql);
  assert.deepEqual(transactionCalls, [
    'CONNECT',
    'BEGIN',
    'INSERT INTO users (email) VALUES ($1)',
    'COMMIT',
    'ROLLBACK',
    'RELEASE'
  ]);
  assert.equal(transactionCalls.filter(sql => sql.startsWith('INSERT')).length, 1);
  await database.close();
});

test('transaction releases a client after query failure and preserves sanitized failure', async () => {
  const secretUrl = 'postgresql://test-user:test@db.example.test/propinet';
  const { database: failing, pool: failingPool } = makeDatabase();
  await failing.initialize();
  failingPool.clientQueryError = sql => sql === 'SELECT $1'
    ? Object.assign(new Error(`database failure: ${secretUrl}`), { code: 'ECONNRESET' })
    : null;
  await assert.rejects(
    failing.transaction(transaction => transaction.query('SELECT $1', ['value'])),
    error => {
      assert.equal(error.message, 'PostgreSQL query failed.');
      assert.equal(error.message.includes('top-secret'), false);
      return true;
    }
  );
  assert.deepEqual(failingPool.calls.slice(-4).map(call => call.sql), [
    'BEGIN',
    'SELECT $1',
    'ROLLBACK',
    'RELEASE'
  ]);
  assert.equal(failingPool.calls.at(-1).error, undefined);
  assert.equal(failing.isReady(), false);
  await failing.close();
  assert.ok(failingPool.calls.some(call => call.sql === 'RELEASE'));
});

test('transaction rollback failure reports an uncertain outcome and destroys the client', async () => {
  const { database, pool } = makeDatabase();
  await database.initialize();
  const callbackError = new Error('transaction callback failed');
  pool.clientQueryError = sql => sql === 'ROLLBACK'
    ? Object.assign(new Error('rollback failed'), { code: 'ECONNRESET' })
    : null;

  await assert.rejects(
    database.transaction(async () => {
      throw callbackError;
    }),
    error => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.outcomeUnknown, true);
      assert.equal(error.errors[0], callbackError);
      assert.ok(error.errors[1] instanceof Error);
      assert.equal(
        error.errors[1].message,
        'PostgreSQL transaction rollback failed; transaction outcome may be unknown.'
      );
      assert.equal(error.errors[1].cause.code, 'ECONNRESET');
      return true;
    }
  );
  assert.equal(pool.calls.at(-1).sql, 'RELEASE');
  assert.equal(pool.calls.at(-1).error.code, 'ECONNRESET');
  assert.equal(database.isReady(), false);
  await database.close();
});

test('rollback failure preserves the original commit failure', async () => {
  const { database, pool } = makeDatabase();
  await database.initialize();
  pool.clientQueryError = sql => {
    if (sql === 'COMMIT') return Object.assign(new Error('commit failed'), { code: 'ECONNRESET' });
    if (sql === 'ROLLBACK') return Object.assign(new Error('rollback failed'), { code: 'EPIPE' });
    return null;
  };

  await assert.rejects(
    database.transaction(transaction => transaction.query('SELECT 1')),
    error => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.outcomeUnknown, true);
      assert.equal(
        error.errors[0].message,
        'PostgreSQL transaction outcome is unknown; do not retry the operation automatically.'
      );
      assert.equal(error.errors[0].cause.code, 'ECONNRESET');
      assert.equal(
        error.errors[1].message,
        'PostgreSQL transaction rollback failed; transaction outcome may be unknown.'
      );
      assert.equal(error.errors[1].cause.code, 'EPIPE');
      return true;
    }
  );
  assert.deepEqual(pool.calls.slice(-4).map(call => call.sql), [
    'SELECT 1',
    'COMMIT',
    'ROLLBACK',
    'RELEASE'
  ]);
  await database.close();
});

test('connection failures are sanitized and leave the adapter not ready', async () => {
  const secretUrl = 'postgresql://test-user:test@db.example.test/propinet';
  const logged = [];
  const logger = { error: (...args) => logged.push(args) };
  const { database, pool } = makeDatabase(validEnvironment({ DATABASE_URL: secretUrl }), {
    connectError: new Error(`failed to connect to ${secretUrl}`)
  }, logger);

  await assert.rejects(
    database.initialize(),
    error => {
      assert.ok(error instanceof DatabaseError);
      assert.equal(error.message, 'PostgreSQL connection verification failed.');
      assert.equal(error.message.includes(secretUrl), false);
      return true;
    }
  );
  assert.equal(database.isReady(), false);
  pool.emit('error', new Error(`idle connection failed: ${secretUrl}`));
  assert.equal(logged.length, 1);
  assert.equal(JSON.stringify(logged).includes(secretUrl), false);
  assert.equal(JSON.stringify(logged).includes('top-secret'), false);
  await database.close();
});

test('pool errors clear readiness and successful query restores it', async () => {
  const { database, pool } = makeDatabase();
  await database.initialize();
  pool.emit('error', Object.assign(new Error('socket lost'), { code: 'ECONNRESET' }));
  assert.equal(database.isReady(), false);

  await database.verifyConnection();
  assert.equal(database.isReady(), true);
  await database.close();
});

test('graceful shutdown ends the pool once and rejects later operations', async () => {
  const { database, pool } = makeDatabase();
  await database.initialize();
  const firstClose = database.close();
  const secondClose = database.close();
  assert.equal(firstClose, secondClose);
  await firstClose;

  assert.equal(pool.ended, true);
  assert.equal(database.isReady(), false);
  await assert.rejects(database.query('SELECT 1'), /database is closed/);
});

test('adapter validates query inputs before passing them to pg', async () => {
  const { database } = makeDatabase();
  await database.initialize();
  await assert.rejects(database.query('', []), /non-empty string/);
  await assert.rejects(database.query('SELECT 1', 'not-an-array'), /array/);
  await database.close();
});
