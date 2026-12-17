const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Worker } = require('node:worker_threads');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { after, test } = require('node:test');
const originalTmpdir = process.env.TMPDIR;
const testTmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-async-database-tests-'));
let lockContenderCleanupFailed = false;
process.env.TMPDIR = testTmpdir;
after(() => {
  if (originalTmpdir === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = originalTmpdir;
  if (!lockContenderCleanupFailed) fs.rmSync(testTmpdir, { recursive: true, force: true });
});
const SynchronousDatabase = require('better-sqlite3');
const createAsyncDatabase = require('../src/async-database');
const AsyncSqliteDatabase = require('../src/sqlite-async-database');
const { assertDatabaseContract } = require('../src/database-contract');
const { DatabaseError } = require('../src/database-errors');

const developmentEnvironment = (overrides = {}) => ({
  NODE_ENV: 'development',
  PROPINET_LOCAL_DEVELOPMENT: 'true',
  ...overrides
});

const productionPostgresEnvironment = (overrides = {}) => ({
  NODE_ENV: 'production',
  DATABASE_BACKEND: 'postgres',
  DATABASE_URL: 'postgresql://test-user:test@127.0.0.1/propinet_test_async',
  ...overrides
});

test('database selection defaults to SQLite only outside production', () => {
  const config = createAsyncDatabase.resolveDatabaseConfig(developmentEnvironment());
  assert.deepEqual(config, {
    backend: 'sqlite',
    filename: path.join(__dirname, '..', 'data', 'propinet.db')
  });
  assert.throws(
    () => createAsyncDatabase.resolveDatabaseConfig({ NODE_ENV: 'production' }),
    /explicit DATABASE_BACKEND/
  );
});

test('invalid and ambiguous production database configuration is rejected', () => {
  for (const environment of [
    { NODE_ENV: 'production', DATABASE_BACKEND: 'sqlite' },
    { NODE_ENV: 'production', DATABASE_BACKEND: 'sqlite', DATABASE_PATH: ':memory:' },
    { NODE_ENV: 'production', DATABASE_BACKEND: 'sqlite', DATABASE_PATH: '   ' },
    { NODE_ENV: 'production', DATABASE_BACKEND: 'sqlite', DATABASE_PATH: 'test\0.sqlite' },
    { NODE_ENV: 'production', DATABASE_BACKEND: 'postgres' },
    { NODE_ENV: 'development', DATABASE_BACKEND: 'mysql' },
    developmentEnvironment({
      DATABASE_BACKEND: 'sqlite',
      DATABASE_URL: 'postgresql://test-user:test@localhost/db'
    }),
    productionPostgresEnvironment({ LOCAL_POSTGRES_ENABLED: 'true' })
  ]) {
    assert.throws(() => createAsyncDatabase.resolveDatabaseConfig(environment));
  }
  assert.throws(
    () => createAsyncDatabase.resolveDatabaseConfig(productionPostgresEnvironment({
      DATABASE_URL: 'not-a-postgres-url'
    })),
    /valid PostgreSQL connection URL/
  );
});

test('production SQLite uses the configured persistent path across adapter restarts', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-production-sqlite-path-'));
  const directory = path.join(root, 'data');
  fs.mkdirSync(directory, { mode: 0o777 });
  fs.chmodSync(directory, 0o777);
  const filename = path.join(directory, 'persistent.sqlite');
  const environment = {
    NODE_ENV: 'production',
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: filename
  };
  try {
    let database = await createAsyncDatabase(environment);
    try {
      await database.exec('CREATE TABLE persistent_values (value TEXT NOT NULL)');
      await database.run('INSERT INTO persistent_values (value) VALUES (?)', ['preserved']);
      assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
      assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
      for (const sidecar of [`${filename}-wal`, `${filename}-shm`]) {
        assert.equal(fs.existsSync(sidecar), true, `${sidecar} should exist while SQLite is active`);
        assert.equal(fs.statSync(sidecar).mode & 0o777, 0o600);
        if (typeof process.getuid === 'function') {
          assert.equal(fs.statSync(sidecar).uid, process.getuid());
        }
      }
      if (typeof process.getuid === 'function') {
        assert.equal(fs.statSync(directory).uid, process.getuid());
        assert.equal(fs.statSync(filename).uid, process.getuid());
      }
    } finally {
      await database.close();
    }

    database = await createAsyncDatabase(environment);
    try {
      assert.equal(database.isReady(), true);
      assert.deepEqual(await database.all('SELECT value FROM persistent_values', []), [{
        value: 'preserved'
      }]);
      assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
      assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
    } finally {
      await database.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('async SQLite holds the process lock until every shared connection closes', { timeout: 90000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-async-instance-lock-'));
  const filename = path.join(directory, 'database.sqlite');
  const hardlink = path.join(directory, 'hardlink.sqlite');
  const symlink = path.join(directory, 'symlink.sqlite');
  let first;
  let second;
  const trySynchronousStartup = databasePath => spawnSync(process.execPath, ['-e', `
    const database = require('./src/db');
    database.close();
  `], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      DATABASE_PATH: databasePath
    },
    encoding: 'utf8',
    timeout: 10000,
    killSignal: 'SIGKILL'
  });
  try {
    first = await createAsyncDatabase(developmentEnvironment({ DATABASE_PATH: filename }));
    await first.exec('CREATE TABLE lock_fixture (value TEXT)');
    fs.linkSync(filename, hardlink);
    fs.symlinkSync(filename, symlink);
    second = new AsyncSqliteDatabase(symlink);
    await second.initialize();
    assert.equal(second.instanceLock.path, first.instanceLock.path);

    for (const alias of [filename, hardlink, symlink]) {
      const result = trySynchronousStartup(alias);
      assert.ifError(result.error);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /SQLite supports one API process per database/);
    }

    await first.close();
    first = null;
    const blocked = trySynchronousStartup(filename);
    assert.ifError(blocked.error);
    assert.notEqual(blocked.status, 0);
    assert.match(blocked.stderr, /SQLite supports one API process per database/);

    await second.close();
    second = null;
    const linkedRestart = trySynchronousStartup(filename);
    assert.ifError(linkedRestart.error);
    assert.notEqual(linkedRestart.status, 0);
    assert.match(linkedRestart.stderr, /hard links/);
    fs.unlinkSync(hardlink);
    const restarted = trySynchronousStartup(filename);
    assert.ifError(restarted.error);
    assert.equal(restarted.status, 0, restarted.stderr);
  } finally {
    if (first) await first.close();
    if (second) await second.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('failed async SQLite initialization releases its instance lock', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-async-lock-failure-'));
  const filename = path.join(directory, 'database.sqlite');
  class FailingWorker {
    constructor() {
      throw new Error('synthetic worker startup failure');
    }
  }
  try {
    const failed = new AsyncSqliteDatabase(filename, { WorkerClass: FailingWorker });
    await assert.rejects(failed.initialize(), /synthetic worker startup failure/);
    assert.equal(fs.existsSync(`${filename}.instance-lock`), false);
    const reopened = await createAsyncDatabase(developmentEnvironment({ DATABASE_PATH: filename }));
    await reopened.close();

    const invalidFilename = path.join(directory, 'invalid.sqlite');
    fs.writeFileSync(invalidFilename, 'not a sqlite database');
    const invalid = new AsyncSqliteDatabase(invalidFilename);
    await assert.rejects(invalid.initialize(), /SQLite database operation failed/);
    assert.equal(fs.existsSync(`${invalidFilename}.instance-lock`), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('failed synchronous SQLite initialization closes the connection and releases its lock', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-sync-lock-failure-'));
  const filename = path.join(directory, 'database.sqlite');
  const script = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const Module = require('node:module');
    const path = require('node:path');
    const originalLoad = Module._load;
    const databaseModule = path.resolve('./src/db.js');
    let firstDatabase;
    let failMigration = true;
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === databaseModule && request === 'better-sqlite3') {
        const Database = originalLoad.call(this, request, parent, isMain);
        return function(...args) {
          const database = new Database(...args);
          if (!firstDatabase) firstDatabase = database;
          return database;
        };
      }
      if (parent?.filename === databaseModule && request === './sqlite-migrations') {
        const migrate = originalLoad.call(this, request, parent, isMain);
        return (...args) => {
          if (failMigration) {
            failMigration = false;
            throw new Error('synthetic migration failure');
          }
          return migrate(...args);
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    assert.throws(() => require('./src/db'), /synthetic migration failure/);
    assert.equal(firstDatabase.open, false);
    assert.equal(fs.existsSync(process.env.DATABASE_PATH + '.instance-lock'), false);
    const database = require('./src/db');
    assert.equal(database.open, true);
    database.close();
    assert.equal(fs.existsSync(process.env.DATABASE_PATH + '.instance-lock'), false);
  `;
  try {
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        PATH: process.env.PATH,
        TMPDIR: directory,
        NODE_ENV: 'development',
        PROPINET_LOCAL_DEVELOPMENT: 'true',
        HOST: '127.0.0.1',
        DATABASE_PATH: filename
      },
      encoding: 'utf8',
      timeout: 10000
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('a failed async acquisition leaves an existing instance lock untouched', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-foreign-lock-'));
  const filename = path.join(directory, 'database.sqlite');
  const lockPath = `${filename}.instance-lock`;
  try {
    fs.writeFileSync(filename, '');
    fs.writeFileSync(lockPath, 'other-owner\n');
    const database = new AsyncSqliteDatabase(filename);
    await assert.rejects(database.initialize(), /SQLite supports one API process per database/);
    await database.close();
    assert.equal(fs.readFileSync(lockPath, 'utf8'), 'other-owner\n');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('simultaneous async SQLite process startups allow only one owner', { timeout: 30000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-async-lock-race-'));
  const filename = path.join(directory, 'database.sqlite');
  const script = `
    const createDatabase = require('./src/async-database');
    process.once('message', async () => {
      try {
        const database = await createDatabase({ NODE_ENV: 'development', DATABASE_PATH: process.argv[1] });
        process.send({ opened: true });
        process.once('message', async () => {
          await database.close();
          process.disconnect();
        });
      } catch (error) {
        process.send({ opened: false, message: error.message }, () => process.disconnect());
      }
    });
  `;
  const children = [];
  t.after(() => cleanupLockContenders(children, directory));
  for (let index = 0; index < 2; index += 1) {
    children.push(spawn(process.execPath, ['-e', script, filename], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, TMPDIR: directory },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    }));
  }
  const replies = children.map(child => new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`SQLite contender exited before reporting: ${code}`)));
  }));
  children.forEach(child => child.send('start'));
  const results = await Promise.all(replies);
  assert.equal(results.filter(result => result.opened).length, 1);
  const loser = results.find(result => !result.opened);
  assert.match(loser.message, /SQLite supports one API process per database/);
  const winner = children[results.findIndex(result => result.opened)];
  const exited = new Promise(resolve => winner.once('exit', resolve));
  winner.send('close');
  await exited;

  const reopened = startLockContender(directory, 'async');
  children.push(reopened);
  assert.deepEqual(await nextLockMessage(reopened), { ready: true });
  assert.deepEqual(await sendLockCommand(reopened, 'open'), { opened: true });
  assert.deepEqual(await sendLockCommand(reopened, 'close'), { closed: true });
});

const lockContenderScript = `
  const mode = process.argv[1];
  if (process.env.LOCK_RACE_BARRIER) {
    const fs = require('node:fs');
    const path = require('node:path');
    const openSync = fs.openSync;
    const lockPath = path.join(fs.realpathSync(process.env.TMPDIR), 'database.sqlite.maintenance-lock');
    const releasePath = path.join(process.env.TMPDIR, 'release');
    let waiting = true;
    fs.openSync = function(filename, flags, ...args) {
      if (waiting && filename === lockPath && flags === 'wx') {
        waiting = false;
        fs.writeFileSync(path.join(process.env.TMPDIR, mode + '.ready'), '', { flag: 'wx' });
        const deadline = Date.now() + 15000;
        const sleeper = new Int32Array(new SharedArrayBuffer(4));
        while (!fs.existsSync(releasePath)) {
          if (Date.now() >= deadline) throw new Error('Lock race barrier timed out.');
          Atomics.wait(sleeper, 0, 0, 10);
        }
      }
      return openSync.call(this, filename, flags, ...args);
    };
  }
  let database;
  const open = async () => {
    if (mode === 'sync') {
      database = require('./src/db');
    } else {
      database = await require('./src/async-database')(process.env);
    }
  };
  const execute = async sql => {
    if (mode === 'sync') database.exec(sql);
    else await database.exec(sql);
  };
  const read = async () => mode === 'sync'
    ? database.prepare('SELECT value FROM lock_race').get()
    : database.get('SELECT value FROM lock_race');
  process.on('message', async command => {
    try {
      if (command === 'open') {
        await open();
        process.send({ opened: true });
      } else if (command === 'write') {
        await execute("CREATE TABLE lock_race (value TEXT); INSERT INTO lock_race VALUES ('preserved')");
        process.send({ row: await read() });
      } else if (command === 'read') {
        process.send({ row: await read() });
      } else if (command === 'close') {
        await database.close();
        process.send({ closed: true }, () => process.disconnect());
      }
    } catch (error) {
      process.send({ error: error.message });
    }
  });
  process.send({ ready: true });
`;

const startLockContender = (directory, mode, { coordinateStartup = false } = {}) => {
  const child = spawn(process.execPath, ['-e', lockContenderScript, mode], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      PATH: process.env.PATH,
      TMPDIR: directory,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      DATABASE_PATH: path.join(directory, 'database.sqlite'),
      ...(coordinateStartup ? { LOCK_RACE_BARRIER: 'true' } : {})
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
  return child;
};

const nextLockMessage = child => new Promise((resolve, reject) => {
  if (child.exitCode !== null || child.signalCode !== null) {
    reject(new Error(`Lock contender exited before responding: ${child.exitCode ?? child.signalCode}`));
    return;
  }
  const cleanup = () => {
    child.off('message', onMessage);
    child.off('exit', onExit);
    child.off('error', onError);
  };
  const onMessage = message => {
    cleanup();
    resolve(message);
  };
  const onExit = (code, signal) => {
    cleanup();
    reject(new Error(`Lock contender exited before responding: ${code || signal}`));
  };
  const onError = error => {
    cleanup();
    reject(error);
  };
  child.once('message', onMessage);
  child.once('exit', onExit);
  child.once('error', onError);
});

const sendLockCommand = (child, command) => {
  const reply = nextLockMessage(child);
  child.send(command);
  return reply;
};

const cleanupLockContenders = async (children, directory) => {
  const results = await Promise.allSettled(children.map(child => {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        child.off('exit', onExit);
        child.off('error', onError);
      };
      const onExit = () => { cleanup(); resolve(); };
      const onError = error => { cleanup(); reject(error); };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out stopping lock contender ${child.pid}.`));
      }, 5000);
      child.once('exit', onExit);
      child.once('error', onError);
      try {
        if (child.kill('SIGKILL')) return;
        cleanup();
        reject(new Error(`Could not stop lock contender ${child.pid}.`));
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }));
  const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
  if (errors.length) {
    lockContenderCleanupFailed = true;
    throw new AggregateError(errors, `Could not safely clean up lock contenders in ${directory}.`);
  }
  fs.rmSync(directory, { recursive: true, force: true });
};

test('lock contender cleanup removes locks after terminating an owner', { timeout: 30000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-lock-cleanup-'));
  const children = [];
  t.after(() => cleanupLockContenders(children, directory));
  const child = spawn(process.execPath, ['-e', `
    require('./src/sqlite-instance-lock')(process.env.DATABASE_PATH);
    process.on('message', () => {});
    process.send({ locked: true });
  `], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, TMPDIR: directory, DATABASE_PATH: path.join(directory, 'database.sqlite') },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
  children.push(child);
  assert.deepEqual(await nextLockMessage(child), { locked: true });
  const identity = fs.statSync(path.join(directory, 'database.sqlite'), { bigint: true });
  const userId = typeof process.getuid === 'function' ? process.getuid() : 'user';
  const identityLock = path.join(
    directory, `propinet-global-sqlite-locks-${userId}`, `${identity.dev}-${identity.ino}.instance-lock`
  );
  assert.equal(fs.existsSync(identityLock), true);
  await cleanupLockContenders(children, directory);
  assert.equal(child.signalCode, 'SIGKILL');
  assert.equal(fs.existsSync(directory), false);
});

test('simultaneous sync and async SQLite startups have one owner', { timeout: 30000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-mixed-lock-race-'));
  const children = [];
  t.after(() => cleanupLockContenders(children, directory));
  for (const mode of ['sync', 'async']) {
    children.push(startLockContender(directory, mode, { coordinateStartup: true }));
  }

  assert.deepEqual(await Promise.all(children.map(nextLockMessage)), [{ ready: true }, { ready: true }]);
  const attempts = Promise.all(children.map(child => sendLockCommand(child, 'open')));
  const deadline = Date.now() + 10000;
  await Promise.race([
    (async () => {
      while (!['sync', 'async'].every(mode => fs.existsSync(path.join(directory, `${mode}.ready`)))) {
        assert.ok(Date.now() < deadline, 'Both contenders must reach the lock acquisition barrier.');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    })(),
    attempts.then(() => { throw new Error('Lock contenders responded before the barrier was released.'); })
  ]);
  fs.writeFileSync(path.join(directory, 'release'), '', { flag: 'wx' });
  const results = await attempts;
  const winnerIndex = results.findIndex(result => result.opened);
  assert.notEqual(winnerIndex, -1);
  assert.equal(results.filter(result => result.opened).length, 1);
  const loserIndex = 1 - winnerIndex;
  assert.match(results[loserIndex].error, /SQLite supports one API process per database/);

  assert.deepEqual(await sendLockCommand(children[winnerIndex], 'write'), { row: { value: 'preserved' } });
  assert.match(
    (await sendLockCommand(children[loserIndex], 'open')).error,
    /SQLite supports one API process per database/
  );
  assert.deepEqual(await sendLockCommand(children[winnerIndex], 'close'), { closed: true });
  assert.deepEqual(await sendLockCommand(children[loserIndex], 'open'), { opened: true });
  assert.deepEqual(await sendLockCommand(children[loserIndex], 'read'), { row: { value: 'preserved' } });
  assert.deepEqual(await sendLockCommand(children[loserIndex], 'close'), { closed: true });
});

test('abrupt SQLite owner termination requires manual stale-lock recovery', { timeout: 30000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-stale-lock-'));
  const filename = path.join(directory, 'database.sqlite');
  const owner = startLockContender(directory, 'async');
  const children = [owner];
  t.after(() => cleanupLockContenders(children, directory));

  assert.deepEqual(await nextLockMessage(owner), { ready: true });
  assert.deepEqual(await sendLockCommand(owner, 'open'), { opened: true });
  assert.deepEqual(await sendLockCommand(owner, 'write'), { row: { value: 'preserved' } });

  const identity = fs.statSync(filename, { bigint: true });
  const userId = typeof process.getuid === 'function' ? process.getuid() : 'user';
  const lockPaths = [
    `${filename}.instance-lock`,
    path.join(directory, `propinet-global-sqlite-locks-${userId}`, `${identity.dev}-${identity.ino}.instance-lock`)
  ];
  const contents = lockPaths.map(lockPath => fs.readFileSync(lockPath, 'utf8'));
  assert.match(contents[0], new RegExp(`^${owner.pid}:`));
  assert.equal(contents[0], contents[1]);

  const ownerExited = new Promise(resolve => owner.once('exit', (code, signal) => resolve({ code, signal })));
  assert.equal(owner.kill('SIGKILL'), true);
  assert.deepEqual(await ownerExited, { code: null, signal: 'SIGKILL' });

  const contender = startLockContender(directory, 'sync');
  children.push(contender);
  assert.deepEqual(await nextLockMessage(contender), { ready: true });
  assert.match(
    (await sendLockCommand(contender, 'open')).error,
    /SQLite supports one API process per database/
  );
  assert.equal(fs.readFileSync(lockPaths[0], 'utf8'), contents[0]);
  assert.equal(fs.readFileSync(lockPaths[1], 'utf8'), contents[1]);
  fs.unlinkSync(lockPaths[0]);
  assert.match(
    (await sendLockCommand(contender, 'open')).error,
    /SQLite supports one API process per database/
  );
  assert.equal(fs.readFileSync(lockPaths[1], 'utf8'), contents[1]);
  fs.unlinkSync(lockPaths[1]);

  assert.deepEqual(await sendLockCommand(contender, 'open'), { opened: true });
  assert.deepEqual(await sendLockCommand(contender, 'read'), { row: { value: 'preserved' } });
  assert.deepEqual(await sendLockCommand(contender, 'close'), { closed: true });
});

test('SQLite adapter initializes asynchronously and provides query result compatibility', async () => {
  const database = await createAsyncDatabase(developmentEnvironment({
    DATABASE_PATH: ':memory:'
  }));
  try {
    assert.ok(database instanceof AsyncSqliteDatabase);
    assert.equal(assertDatabaseContract(database), database);
    assert.equal(database.isReady(), true);
    const created = await database.query(
      'CREATE TABLE entries (id INTEGER PRIMARY KEY, value TEXT NOT NULL)',
      []
    );
    assert.equal(created.command, 'CREATE');
    assert.equal(created.rowCount, 0);

    const inserted = await database.query(
      'INSERT INTO entries (id, value) VALUES (?, ?)',
      [1, 'async sqlite']
    );
    assert.equal(inserted.rowCount, 1);
    const selected = await database.query('SELECT id, value FROM entries WHERE id = ?', [1]);
    assert.deepEqual(selected.rows, [{ id: 1, value: 'async sqlite' }]);
    assert.equal(selected.rowCount, 1);
  } finally {
    await database.close();
  }
});

test('SQLite adapter and transaction expose the complete shared async contract', async () => {
  const database = await createAsyncDatabase(developmentEnvironment({
    DATABASE_PATH: ':memory:'
  }));
  try {
    await database.exec('CREATE TABLE entries (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL)');
    assert.deepEqual(await database.run('INSERT INTO entries (value) VALUES (?)', ['contract']), {
      changes: 1,
      rowCount: 1,
      insertId: 1,
      command: 'INSERT'
    });
    assert.deepEqual(await database.get('SELECT value FROM entries WHERE id = ?', [1]), {
      value: 'contract'
    });
    assert.deepEqual(await database.all('SELECT value FROM entries', []), [{ value: 'contract' }]);

    assert.deepEqual(await database.run(
      'UPDATE entries SET value = ? WHERE id = ?',
      ['updated', 1]
    ), {
      changes: 1,
      rowCount: 1,
      insertId: null,
      command: 'UPDATE'
    });
    assert.deepEqual(await database.run(
      'UPDATE entries SET value = ? WHERE id = ?',
      ['missing', 999]
    ), {
      changes: 0,
      rowCount: 0,
      insertId: null,
      command: 'UPDATE'
    });
    assert.deepEqual(await database.get('SELECT value FROM entries WHERE id = ?', [1]), {
      value: 'updated'
    });

    await database.transaction(async transaction => {
      assert.equal(typeof transaction.get, 'function');
      assert.equal(typeof transaction.all, 'function');
      assert.equal(typeof transaction.run, 'function');
      assert.equal(typeof transaction.exec, 'function');
      await transaction.exec('CREATE TABLE transaction_entries (value TEXT NOT NULL)');
      await transaction.run('INSERT INTO transaction_entries (value) VALUES (?)', ['transaction']);
      assert.deepEqual(await transaction.get('SELECT value FROM transaction_entries', []), {
        value: 'transaction'
      });
      assert.deepEqual(await transaction.all('SELECT value FROM transaction_entries', []), [{
        value: 'transaction'
      }]);
    });
  } finally {
    await database.close();
  }
});

test('SQLite queries bind untrusted values and resist SQL injection', async () => {
  const database = await createAsyncDatabase(developmentEnvironment({
    DATABASE_PATH: ':memory:'
  }));
  try {
    await database.query('CREATE TABLE accounts (email TEXT NOT NULL)', []);
    const maliciousValue = "x'); DROP TABLE accounts; --";
    await database.query('INSERT INTO accounts (email) VALUES (?)', [maliciousValue]);

    const result = await database.query('SELECT email FROM accounts', []);
    assert.deepEqual(result.rows, [{ email: maliciousValue }]);
    await database.query('INSERT INTO accounts (email) VALUES (?)', ['second@example.test']);
    assert.equal((await database.query('SELECT email FROM accounts', [])).rowCount, 2);
  } finally {
    await database.close();
  }
});

test('SQLite transactions commit and rollback atomically', async () => {
  const database = await createAsyncDatabase(developmentEnvironment({
    DATABASE_PATH: ':memory:'
  }));
  try {
    await database.query('CREATE TABLE values_table (value INTEGER NOT NULL)', []);
    const transactionResult = await database.transaction(async transaction => {
      await transaction.query('INSERT INTO values_table (value) VALUES (?)', [10]);
      return 'committed';
    });
    assert.equal(transactionResult, 'committed');
    assert.deepEqual(
      (await database.query('SELECT value FROM values_table', [])).rows,
      [{ value: 10 }]
    );

    await assert.rejects(database.transaction(async transaction => {
      await transaction.query('INSERT INTO values_table (value) VALUES (?)', [20]);
      throw new Error('abort transaction');
    }), /abort transaction/);
    assert.deepEqual(
      (await database.query('SELECT value FROM values_table', [])).rows,
      [{ value: 10 }]
    );
  } finally {
    await database.close();
  }
});

test('SQLite deferred constraint failures roll back without poisoning the connection', async () => {
  const database = await createAsyncDatabase(developmentEnvironment({
    DATABASE_PATH: ':memory:'
  }));
  try {
    await database.query('CREATE TABLE parent (id INTEGER PRIMARY KEY)', []);
    await database.query(
      'CREATE TABLE child (parent_id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)',
      []
    );
    await assert.rejects(database.transaction(transaction => (
      transaction.query('INSERT INTO child (parent_id) VALUES (?)', [999])
    )), error => {
      assert.ok(error instanceof DatabaseError);
      assert.equal(error.outcomeUnknown, false);
      return true;
    });
    assert.equal(database.isReady(), true);
    assert.deepEqual((await database.query('SELECT * FROM child', [])).rows, []);
  } finally {
    await database.close();
  }
});

test('SQLite serializes a concurrent query behind an active transaction', async () => {
  const database = await createAsyncDatabase(developmentEnvironment({
    DATABASE_PATH: ':memory:'
  }));
  try {
    await database.query('CREATE TABLE state (value INTEGER NOT NULL)', []);
    let releaseTransaction;
    let transactionStarted;
    const started = new Promise(resolve => {
      transactionStarted = resolve;
    });
    const transactionGate = new Promise(resolve => {
      releaseTransaction = resolve;
    });
    const transactionPromise = database.transaction(async transaction => {
      await transaction.query('INSERT INTO state (value) VALUES (?)', [1]);
      transactionStarted();
      await transactionGate;
    });
    await started;
    const queryPromise = database.query('SELECT COUNT(*) AS count FROM state', []);
    releaseTransaction();
    await transactionPromise;
    assert.deepEqual((await queryPromise).rows, [{ count: 1 }]);
  } finally {
    await database.close();
  }
});

test('SQLite operation failures use sanitized consistent database errors', async () => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-db-failure-'));
  try {
    const database = new AsyncSqliteDatabase(temporaryDirectory);
    await assert.rejects(
      database.initialize(),
      error => {
        assert.ok(error instanceof DatabaseError);
        assert.equal(error.message, 'SQLite database operation failed.');
        assert.equal(error.message.includes(temporaryDirectory), false);
        return true;
      }
    );
    await database.close();
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test('graceful SQLite shutdown is idempotent and rejects later queries', async () => {
  const database = await createAsyncDatabase(developmentEnvironment({
    DATABASE_PATH: ':memory:'
  }));
  const firstClose = database.close();
  assert.equal(firstClose, database.close());
  await firstClose;
  assert.equal(database.isReady(), false);
  await assert.rejects(database.query('SELECT 1', []), /not available/);
});

test('SQLite worker failure rejects pending operations and cleanup terminates the worker', async () => {
  class FailingWorker extends EventEmitter {
    constructor() {
      super();
      this.terminated = false;
      this.pendingOperation = null;
    }

    postMessage({ id, operation }) {
      if (operation === 'initialize') {
        queueMicrotask(() => this.emit('message', { id, result: true }));
      } else {
        this.pendingOperation = operation;
      }
    }

    terminate() {
      this.terminated = true;
      return Promise.resolve(0);
    }
  }

  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: FailingWorker });
  await database.initialize();
  const pendingQuery = database.query('SELECT 1', []);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(database.worker.pendingOperation, 'query');

  database.worker.emit('error', new Error('internal worker detail'));
  await assert.rejects(pendingQuery, error => {
    assert.ok(error instanceof DatabaseError);
    assert.equal(error.message, 'SQLite database worker failed.');
    assert.equal(error.outcomeUnknown, false);
    return true;
  });
  assert.equal(database.isReady(), false);
  await database.close();
  assert.equal(database.worker.terminated, true);
  assert.equal(database.pending.size, 0);
});

class ReadinessMockWorker extends EventEmitter {
  constructor() {
    super();
    this.heldOperation = null;
    this.errorCode = null;
    this.terminated = false;
    this.operations = [];
  }

  postMessage({ id, operation }) {
    this.operations.push(operation);
    if (operation === this.heldOperation) {
      this.emit('held', operation);
      return;
    }
    const error = operation === 'query' && this.errorCode
      ? { code: this.errorCode }
      : undefined;
    queueMicrotask(() => this.emit('message', { id, result: true, error }));
  }

  terminate() {
    this.terminated = true;
    return Promise.resolve(0);
  }
}

for (const code of [0, 1]) {
  for (const pending of [false, true]) {
    test(`SQLite readiness regression: unexpected worker exit ${code} ${pending ? 'with pending work' : 'while idle'}`, async () => {
      const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: ReadinessMockWorker });
      await database.initialize();
      const worker = database.worker;
      let outcomes;
      try {
        assert.equal(database.isReady(), true);
        if (pending) {
          worker.heldOperation = 'query';
          const held = new Promise(resolve => worker.once('held', resolve));
          const first = database.query('SELECT 1');
          await held;
          const queued = database.query('SELECT 2');
          outcomes = Promise.allSettled([first, queued]);
        }

        worker.emit('exit', code);
        if (outcomes) {
          const settled = await Promise.race([
            outcomes,
            new Promise(resolve => setImmediate(() => resolve(null)))
          ]);
          assert.ok(settled, 'pending and queued queries must settle after worker exit');
          assert.deepEqual(settled.map(result => result.status), ['rejected', 'rejected']);
          assert.ok(settled.every(result => result.reason instanceof DatabaseError));
        }
        assert.equal(database.isReady(), false);
        await assert.rejects(database.query('SELECT 3'), /not available/);
      } finally {
        if (!database.workerFailed) worker.emit('error', new Error('test cleanup'));
        if (outcomes) await outcomes;
        await database.close();
        assert.equal(worker.terminated, true);
        assert.equal(database.pending.size, 0);
      }
    });
  }
}

test('SQLite readiness regression: worker exit during commit reports an unknown outcome', async () => {
  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: ReadinessMockWorker });
  await database.initialize();
  const worker = database.worker;
  worker.heldOperation = 'commit';
  const held = new Promise(resolve => worker.once('held', resolve));
  const outcome = database.transaction(async () => 'complete').then(
    value => ({ value }),
    error => ({ error })
  );
  try {
    await held;
    worker.emit('exit', 1);
    const result = await outcome;
    assert.ok(result.error instanceof DatabaseError);
    assert.equal(result.error.outcomeUnknown, true);
    assert.equal(database.isReady(), false);
  } finally {
    if (!database.workerFailed) worker.emit('error', new Error('test cleanup'));
    await outcome;
    await database.close();
    assert.equal(worker.terminated, true);
    assert.equal(database.pending.size, 0);
  }
});

for (const [code, ready] of [['SQLITE_CORRUPT', false], ['SQLITE_CONSTRAINT_UNIQUE', true]]) {
  test(`SQLite readiness regression: ${code} operation error ${ready ? 'preserves' : 'clears'} readiness`, async () => {
    const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: ReadinessMockWorker });
    await database.initialize();
    const worker = database.worker;
    try {
      worker.errorCode = code;
      await assert.rejects(database.query('SELECT 1'), error => (
        error instanceof DatabaseError && error.code === code
      ));
      assert.equal(database.isReady(), ready);
    } finally {
      worker.errorCode = null;
      await database.close();
      assert.equal(worker.terminated, true);
      assert.equal(database.pending.size, 0);
    }
  });
}

test('SQLite readiness regression: worker exit immediately after initialization does not restore readiness', async () => {
  class ExitingWorker extends ReadinessMockWorker {
    postMessage({ id, operation }) {
      if (operation === 'initialize') {
        queueMicrotask(() => {
          this.emit('message', { id, result: true });
          this.emit('exit', 0);
        });
        return;
      }
      super.postMessage({ id, operation });
    }
  }
  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: ExitingWorker });
  try {
    await assert.rejects(database.initialize(), /worker failed/);
    assert.equal(database.isReady(), false);
  } finally {
    await database.close();
    assert.equal(database.worker.terminated, true);
  }
});

test('SQLite readiness regression: swallowed corruption prevents transaction commit', async () => {
  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: ReadinessMockWorker });
  await database.initialize();
  const worker = database.worker;
  try {
    worker.errorCode = 'SQLITE_CORRUPT_INDEX';
    await assert.rejects(database.transaction(async transaction => {
      await assert.rejects(transaction.query('SELECT 1'), error => (
        error instanceof DatabaseError && error.code === 'SQLITE_CORRUPT_INDEX'
      ));
    }), /unavailable/);
    assert.equal(database.isReady(), false);
    assert.equal(worker.operations.includes('commit'), false);
  } finally {
    await database.close();
    assert.equal(worker.terminated, true);
  }
});

test('SQLite corruption cleanup terminates the worker before transaction and pending work settle', async () => {
  let releaseTermination;
  const terminationGate = new Promise(resolve => { releaseTermination = resolve; });
  class CorruptWorker extends ReadinessMockWorker {
    constructor() {
      super();
      this.queries = [];
      this.terminationCalls = 0;
    }

    postMessage(message) {
      if (message.operation === 'query') {
        this.operations.push(message.operation);
        this.queries.push(message.id);
        if (this.queries.length === 2) this.emit('queries-held');
        return;
      }
      super.postMessage(message);
    }

    async terminate() {
      this.terminationCalls += 1;
      await terminationGate;
      this.terminated = true;
      return 0;
    }
  }
  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: CorruptWorker });
  await database.initialize();
  const worker = database.worker;
  const held = new Promise(resolve => worker.once('queries-held', resolve));
  let queryOutcomes;
  const transactionOutcome = database.transaction(async transaction => {
    queryOutcomes = Promise.allSettled([
      transaction.query('SELECT 1'),
      transaction.query('SELECT 2')
    ]);
    const results = await queryOutcomes;
    throw results[0].reason;
  }).then(value => ({ value }), error => ({ error }));
  try {
    await held;
    worker.emit('message', { id: worker.queries[0], error: { code: 'SQLITE_CORRUPT' } });
    assert.equal(database.isReady(), false);
    assert.equal(database.pending.size, 0);
    await assert.rejects(database.query('SELECT 3'), /not available/);
    const beforeRelease = await Promise.race([
      transactionOutcome.then(() => 'settled'),
      new Promise(resolve => setImmediate(() => resolve('pending')))
    ]);
    assert.equal(beforeRelease, 'pending');
    assert.equal(worker.terminationCalls, 1);
    releaseTermination();
    const result = await transactionOutcome;
    const queries = await queryOutcomes;
    assert.ok(result.error instanceof DatabaseError);
    assert.equal(result.error.code, 'SQLITE_CORRUPT');
    assert.deepEqual(queries.map(query => query.status), ['rejected', 'rejected']);
    assert.ok(queries.every(query => query.reason instanceof DatabaseError));
    assert.equal(worker.terminated, true);
    assert.equal(worker.operations.includes('commit'), false);
    assert.equal(worker.operations.includes('rollback'), false);
    const close = database.close();
    assert.equal(close, database.close());
    await close;
    assert.equal(worker.terminationCalls, 1);
  } finally {
    releaseTermination();
    await transactionOutcome;
    await database.close();
  }
});

test('SQLite corruption cleanup reports worker termination failure', async () => {
  class TerminationFailureWorker extends ReadinessMockWorker {
    terminate() {
      return Promise.reject(new Error('private worker detail'));
    }
  }
  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: TerminationFailureWorker });
  await database.initialize();
  database.worker.errorCode = 'SQLITE_CORRUPT';
  await assert.rejects(database.transaction(transaction => transaction.query('SELECT 1')), error => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors[0].code, 'SQLITE_CORRUPT');
    assert.match(error.errors[1].message, /cleanup failed/);
    assert.doesNotMatch(String(error.errors[1]), /private worker detail/);
    return true;
  });
  assert.equal(database.isReady(), false);
  const close = database.close();
  assert.equal(close, database.close());
  await assert.rejects(close, /shutdown failed/);
});

test('SQLite corruption cleanup terminates only once if close reports corruption', async () => {
  class CorruptCloseWorker extends ReadinessMockWorker {
    constructor() {
      super();
      this.terminationCalls = 0;
    }

    postMessage(message) {
      if (message.operation === 'close') {
        queueMicrotask(() => this.emit('message', {
          id: message.id,
          error: { code: 'SQLITE_CORRUPT' }
        }));
        return;
      }
      super.postMessage(message);
    }

    terminate() {
      this.terminationCalls += 1;
      return super.terminate();
    }
  }
  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: CorruptCloseWorker });
  await database.initialize();
  const worker = database.worker;
  const close = database.close();
  assert.equal(close, database.close());
  await assert.rejects(close, /shutdown failed/);
  assert.equal(worker.terminationCalls, 1);
  assert.equal(worker.terminated, true);
});

test('SQLite corruption cleanup prevents queued worker operations after corruption', () => {
  const parentPort = new EventEmitter();
  const responses = [];
  const operations = [];
  parentPort.postMessage = response => responses.push(response);
  class MockDatabase {
    constructor() { this.open = true; }
    pragma() {}
    prepare() {
      const error = new Error('synthetic corruption');
      error.code = 'SQLITE_CORRUPT';
      throw error;
    }
    exec(sql) { operations.push(sql); }
    close() { this.open = false; operations.push('close'); }
  }
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sqlite-async-worker.js'), 'utf8');
  vm.runInNewContext(source, {
    require: name => {
      if (name === 'node:worker_threads') return { parentPort, workerData: { filename: ':memory:' } };
      if (name === 'better-sqlite3') return MockDatabase;
      return require(name);
    }
  });
  parentPort.emit('message', { id: 1, operation: 'initialize' });
  parentPort.emit('message', { id: 2, operation: 'begin' });
  parentPort.emit('message', {
    id: 3,
    operation: 'query',
    payload: { sql: 'SELECT 1', parameters: [] }
  });
  parentPort.emit('message', { id: 4, operation: 'commit' });
  parentPort.emit('message', { id: 5, operation: 'close' });
  assert.equal(responses[2].error.code, 'SQLITE_CORRUPT');
  assert.equal(responses[3].error.code, 'SQLITE_CORRUPT');
  assert.deepEqual(operations, ['BEGIN', 'close']);
});

test('SQLite corruption cleanup preserves rollback for recoverable transaction failures', async () => {
  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: ReadinessMockWorker });
  await database.initialize();
  const worker = database.worker;
  try {
    worker.errorCode = 'SQLITE_CONSTRAINT_UNIQUE';
    await assert.rejects(database.transaction(transaction => transaction.query('SELECT 1')), error => (
      error instanceof DatabaseError && error.code === 'SQLITE_CONSTRAINT_UNIQUE'
    ));
    assert.deepEqual(worker.operations, ['initialize', 'begin', 'query', 'rollback']);
    assert.equal(database.isReady(), true);
    assert.equal(worker.terminated, false);
  } finally {
    await database.close();
  }
});

for (const failure of ['serialization', 'rollback', 'rollback corruption']) {
  test(`SQLite transaction cleanup releases a write lock after ${failure}`, async () => {
    class RollbackFailureWorker extends EventEmitter {
      constructor(filename, options) {
        super();
        this.worker = new Worker(filename, options);
        this.worker.on('message', message => this.emit('message', message));
        this.worker.on('error', error => this.emit('error', error));
        this.worker.on('exit', code => this.emit('exit', code));
        this.operations = [];
        this.terminationCalls = 0;
      }

      postMessage(message) {
        this.operations.push(message.operation);
        if (message.operation === 'rollback' && failure !== 'serialization') {
          queueMicrotask(() => this.emit('message', {
            id: message.id,
            error: { code: failure === 'rollback' ? 'SQLITE_IOERR' : 'SQLITE_CORRUPT' }
          }));
          return;
        }
        this.worker.postMessage(message);
      }

      terminate() {
        this.terminationCalls += 1;
        return this.worker.terminate();
      }
    }

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-transaction-cleanup-'));
    const filename = path.join(directory, 'fixture.sqlite');
    let legacy;
    let database;
    const originalError = new Error('transaction aborted');
    try {
      legacy = new SynchronousDatabase(filename, { timeout: 100 });
      legacy.exec('CREATE TABLE entries (value INTEGER NOT NULL)');
      database = new AsyncSqliteDatabase(filename, { WorkerClass: RollbackFailureWorker });
      await database.initialize();
      await assert.rejects(database.transaction(async transaction => {
        await transaction.query('INSERT INTO entries (value) VALUES (1)');
        if (failure === 'serialization') {
          await transaction.query('SELECT ?', [() => {}]);
        }
        throw originalError;
      }), error => {
        if (failure === 'serialization') {
          assert.ok(error instanceof DatabaseError);
          assert.match(error.message, /request failed/);
        } else {
          assert.ok(error instanceof AggregateError);
          assert.equal(error.outcomeUnknown, true);
          assert.equal(error.errors[0], originalError);
          assert.equal(error.errors[1].code, failure === 'rollback' ? 'SQLITE_IOERR' : 'SQLITE_CORRUPT');
        }
        return true;
      });
      assert.equal(database.isReady(), false);
      assert.equal(database.worker.terminationCalls, 1);
      assert.equal(database.worker.operations.includes('commit'), false);
      assert.equal(database.worker.operations.includes('rollback'), failure !== 'serialization');
      legacy.prepare('INSERT INTO entries (value) VALUES (2)').run();
      assert.deepEqual(legacy.prepare('SELECT value FROM entries').all(), [{ value: 2 }]);
      await assert.rejects(database.query('SELECT 1'), /not available/);
    } finally {
      if (database) await database.close();
      if (legacy) legacy.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
}

test('SQLite transaction waits for cleanup when a serialization failure is swallowed', async () => {
  let releaseTermination;
  const terminationGate = new Promise(resolve => { releaseTermination = resolve; });
  class SerializationFailureWorker extends ReadinessMockWorker {
    postMessage(message) {
      if (message.operation === 'query') throw new Error('serialization failed');
      super.postMessage(message);
    }

    async terminate() {
      await terminationGate;
      return super.terminate();
    }
  }
  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: SerializationFailureWorker });
  await database.initialize();
  let queryOutcome;
  const outcome = database.transaction(transaction => {
    queryOutcome = transaction.query('SELECT 1').then(
      value => ({ value }),
      error => ({ error })
    );
  }).then(value => ({ value }), error => ({ error }));
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(database.isReady(), false);
    assert.equal(await Promise.race([
      outcome.then(() => 'settled'),
      new Promise(resolve => setImmediate(() => resolve('pending')))
    ]), 'pending');
    releaseTermination();
    assert.match((await outcome).error.message, /unavailable/);
    assert.match((await queryOutcome).error.message, /request failed/);
    assert.equal(database.worker.operations.includes('commit'), false);
    assert.equal(database.worker.operations.includes('rollback'), false);
  } finally {
    releaseTermination();
    await outcome;
    await database.close();
  }
});

test('SQLite rollback corruption preserves the original and termination failures', async () => {
  class CorruptRollbackWorker extends ReadinessMockWorker {
    postMessage(message) {
      if (message.operation === 'rollback') {
        queueMicrotask(() => this.emit('message', {
          id: message.id,
          error: { code: 'SQLITE_CORRUPT' }
        }));
        return;
      }
      super.postMessage(message);
    }

    terminate() {
      return Promise.reject(new Error('private worker detail'));
    }
  }
  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: CorruptRollbackWorker });
  await database.initialize();
  const originalError = new Error('transaction aborted');
  await assert.rejects(database.transaction(async () => { throw originalError; }), error => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.outcomeUnknown, true);
    assert.equal(error.errors[0], originalError);
    assert.ok(error.errors[1] instanceof AggregateError);
    assert.equal(error.errors[1].errors[0].code, 'SQLITE_CORRUPT');
    assert.match(error.errors[1].errors[1].message, /cleanup failed/);
    return true;
  });
  assert.equal(database.isReady(), false);
  await assert.rejects(database.close(), /shutdown failed/);
});

test('SQLite pending commit preserves unknown outcome when corruption cleanup fails', async () => {
  class PendingCommitWorker extends ReadinessMockWorker {
    postMessage(message) {
      if (message.operation === 'query') {
        this.queryId = message.id;
        return;
      }
      if (message.operation === 'commit') {
        this.emit('held');
        return;
      }
      super.postMessage(message);
    }

    terminate() {
      return Promise.reject(new Error('private worker detail'));
    }
  }
  const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: PendingCommitWorker });
  await database.initialize();
  const worker = database.worker;
  const held = new Promise(resolve => worker.once('held', resolve));
  let queryOutcome;
  const outcome = database.transaction(async transaction => {
    queryOutcome = transaction.query('SELECT 1').then(
      value => ({ value }),
      error => ({ error })
    );
  }).then(value => ({ value }), error => ({ error }));
  await held;
  worker.emit('message', { id: worker.queryId, error: { code: 'SQLITE_CORRUPT' } });
  const result = await outcome;
  assert.ok(result.error instanceof AggregateError);
  assert.equal(result.error.outcomeUnknown, true);
  assert.equal(result.error.errors[0].outcomeUnknown, true);
  assert.match(result.error.errors[1].message, /cleanup failed/);
  const query = await queryOutcome;
  assert.equal(query.error.errors[0].code, 'SQLITE_CORRUPT');
  assert.equal(database.pending.size, 0);
  assert.equal(database.isReady(), false);
  await assert.rejects(database.close(), /shutdown failed/);
});

for (const terminationFails of [false, true]) {
  test(`SQLite corruption during commit reports unknown outcome when termination ${terminationFails ? 'fails' : 'succeeds'}`, async () => {
    class CorruptCommitWorker extends ReadinessMockWorker {
      postMessage(message) {
        if (message.operation === 'commit') {
          queueMicrotask(() => this.emit('message', {
            id: message.id,
            error: { code: 'SQLITE_CORRUPT' }
          }));
          return;
        }
        super.postMessage(message);
      }

      terminate() {
        if (terminationFails) return Promise.reject(new Error('private worker detail'));
        return super.terminate();
      }
    }
    const database = new AsyncSqliteDatabase(':memory:', { WorkerClass: CorruptCommitWorker });
    await database.initialize();
    await assert.rejects(database.transaction(async () => {}), error => {
      assert.equal(error.outcomeUnknown, true);
      if (terminationFails) {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.errors[0].code, 'SQLITE_CORRUPT');
        assert.match(error.errors[1].message, /cleanup failed/);
      } else {
        assert.ok(error instanceof DatabaseError);
        assert.equal(error.cause.code, 'SQLITE_CORRUPT');
      }
      return true;
    });
    assert.equal(database.isReady(), false);
    if (terminationFails) {
      await assert.rejects(database.close(), /shutdown failed/);
    } else {
      await database.close();
    }
  });
}

test('SQLite corruption cleanup releases an active write lock before returning', async () => {
  class CorruptingWorker extends EventEmitter {
    constructor(filename, options) {
      super();
      this.worker = new Worker(filename, options);
      this.worker.on('message', message => this.emit('message', message));
      this.worker.on('error', error => this.emit('error', error));
      this.worker.on('exit', code => this.emit('exit', code));
    }

    postMessage(message) {
      if (message.operation === 'query' && message.payload.sql === 'SELECT synthetic_corruption') {
        queueMicrotask(() => this.emit('message', {
          id: message.id,
          error: { code: 'SQLITE_CORRUPT' }
        }));
        return;
      }
      this.worker.postMessage(message);
    }

    terminate() {
      return this.worker.terminate();
    }
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-corruption-cleanup-'));
  const filename = path.join(directory, 'fixture.sqlite');
  const legacy = new SynchronousDatabase(filename, { timeout: 100 });
  let database;
  try {
    legacy.exec('CREATE TABLE entries (value INTEGER NOT NULL)');
    database = new AsyncSqliteDatabase(filename, { WorkerClass: CorruptingWorker });
    await database.initialize();
    await assert.rejects(database.transaction(async transaction => {
      await transaction.query('INSERT INTO entries (value) VALUES (1)');
      await transaction.query('SELECT synthetic_corruption');
    }), error => error instanceof DatabaseError && error.code === 'SQLITE_CORRUPT');
    legacy.prepare('INSERT INTO entries (value) VALUES (2)').run();
    assert.deepEqual(legacy.prepare('SELECT value FROM entries').all(), [{ value: 2 }]);
  } finally {
    if (database) await database.close();
    legacy.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('async SQLite cleanup does not close or share state with synchronous SQLite callers', async () => {
  const synchronousDatabase = new SynchronousDatabase(':memory:');
  const asynchronousDatabase = new AsyncSqliteDatabase(':memory:');
  try {
    synchronousDatabase.exec('CREATE TABLE sync_entries (value TEXT NOT NULL)');
    synchronousDatabase.prepare('INSERT INTO sync_entries (value) VALUES (?)').run('sync');
    await asynchronousDatabase.initialize();
    await asynchronousDatabase.query(
      'CREATE TABLE async_entries (value TEXT NOT NULL)',
      []
    );
    await asynchronousDatabase.query(
      'INSERT INTO async_entries (value) VALUES (?)',
      ['async']
    );
    assert.deepEqual(
      (await asynchronousDatabase.query('SELECT value FROM async_entries', [])).rows,
      [{ value: 'async' }]
    );

    await asynchronousDatabase.close();
    assert.deepEqual(
      synchronousDatabase.prepare('SELECT value FROM sync_entries').all(),
      [{ value: 'sync' }]
    );
    assert.equal(
      synchronousDatabase.prepare(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE name = 'async_entries'"
      ).get().count,
      0
    );
  } finally {
    await asynchronousDatabase.close();
    synchronousDatabase.close();
  }
});

test('PostgreSQL selection initializes the existing async adapter contract', async () => {
  const calls = [];
  class MockPostgresDatabase {
    constructor(environment) {
      calls.push({ operation: 'construct', environment });
    }

    async initialize() {
      calls.push({ operation: 'initialize' });
    }

    async query(sql, parameters) {
      calls.push({ operation: 'query', sql, parameters });
      return { rows: [{ value: parameters[0] }], rowCount: 1 };
    }

    async get() {}

    async all() {}

    async run() {}

    async exec() {}

    async execScript() {}

    async isReady() {
      return true;
    }

    async transaction(callback) {
      return callback({ query: this.query.bind(this) });
    }

    async close() {
      calls.push({ operation: 'close' });
    }
  }
  const environment = productionPostgresEnvironment();
  const database = await createAsyncDatabase(environment, {
    PostgresDatabaseClass: MockPostgresDatabase
  });

  assert.ok(database instanceof MockPostgresDatabase);
  assert.deepEqual(calls.map(call => call.operation), ['construct', 'initialize']);
  const parameters = ['value; SELECT secret'];
  assert.deepEqual(await database.query('SELECT $1::text', parameters), {
    rows: [{ value: parameters[0] }],
    rowCount: 1
  });
  assert.equal(calls.at(-1).sql, 'SELECT $1::text');
  assert.deepEqual(calls.at(-1).parameters, parameters);
  await database.close();
});

test('PostgreSQL initialization failure closes the adapter and propagates the failure', async () => {
  const calls = [];
  class FailingPostgresDatabase {
    async query() {}

    async get() {}

    async all() {}

    async run() {}

    async exec() {}

    async transaction() {}

    async isReady() {
      return false;
    }

    async initialize() {
      throw new DatabaseError('connection failed safely');
    }

    async close() {
      calls.push('close');
    }
  }
  await assert.rejects(
    createAsyncDatabase(productionPostgresEnvironment(), {
      PostgresDatabaseClass: FailingPostgresDatabase
    }),
    error => error.message === 'connection failed safely'
  );
  assert.deepEqual(calls, ['close']);
});
