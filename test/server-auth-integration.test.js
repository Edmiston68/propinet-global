const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const Database = require('better-sqlite3');
const jwt = require('jsonwebtoken');
const { test } = require('node:test');
const vm = require('node:vm');

const request = (port, route, { method = 'GET', body, token } = {}) => new Promise((resolve, reject) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const req = http.request({
    host: '127.0.0.1',
    port,
    method,
    path: route,
    headers: {
      ...(payload ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Connection: 'close'
    }
  }, res => {
    let responseBody = '';
    res.setEncoding('utf8');
    res.on('data', chunk => { responseBody += chunk; });
    res.on('end', () => resolve({
      status: res.statusCode,
      headers: res.headers,
      body: responseBody ? JSON.parse(responseBody) : null
    }));
  });
  req.on('error', reject);
  if (payload) req.write(payload);
  req.end();
});

const getAvailablePort = () => new Promise((resolve, reject) => {
  const listener = net.createServer();
  listener.once('error', reject);
  listener.listen(0, '127.0.0.1', () => {
    const { port } = listener.address();
    listener.close(error => error ? reject(error) : resolve(port));
  });
});

const createShutdownHarness = async ({ stalledInitialization = false, listenerFailure = false } = {}) => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = source.lastIndexOf('\nlet server;\n');
  assert.notEqual(start, -1);
  const events = [];
  const processStub = new EventEmitter();
  processStub.env = {};
  processStub.exit = code => events.push(`exit:${code}`);
  const listener = new EventEmitter();
  listener.listening = true;
  listener.address = () => ({ port: 1 });
  let finishRequests;
  listener.close = callback => {
    events.push('stop-accepting');
    if (listenerFailure) callback(new Error('listener close failed'));
    else finishRequests = callback;
  };
  let finishDatabase;
  const database = {
    close: () => {
      events.push('async-close-start');
      return new Promise(resolve => { finishDatabase = resolve; });
    }
  };
  let deadline;
  const context = {
    process: processStub,
    console: { log() {}, error: message => events.push(message) },
    setTimeout: (callback, milliseconds) => {
      events.push(`deadline:${milliseconds}`);
      deadline = { callback, unref() {} };
      return deadline;
    },
    clearTimeout: timer => {
      assert.equal(timer, deadline);
      events.push('deadline-cleared');
    },
    createAsyncDatabase: () => stalledInitialization
      ? new Promise(() => {})
      : Promise.resolve(database),
    databaseEnvironment: {},
    stagingBackupSettings: null,
    db: { close: () => events.push('sync-close') },
    asyncHandler: { waitForIdle: async () => {} },
    createAuth: () => ({}),
    createAuthRateLimits: () => ({}),
    businessRouter: { setSharedDatabase() {} },
    monetizationRouter: { setSharedDatabase() {} },
    app: {
      listen: () => {
        queueMicrotask(() => listener.emit('listening'));
        return listener;
      }
    },
    productionEnvironment: false,
    port: 0,
    logNotificationConfiguration() {}
  };
  vm.runInNewContext(source.slice(start), context);
  await new Promise(resolve => setImmediate(resolve));
  return {
    events,
    signal: name => processStub.emit(name),
    finishRequests: () => finishRequests(),
    finishDatabase: () => finishDatabase(),
    expireDeadline: () => deadline.callback()
  };
};

test('shutdown drains requests and closes databases once after repeated signals', async () => {
  const harness = await createShutdownHarness();
  harness.signal('SIGTERM');
  harness.signal('SIGINT');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(harness.events, ['deadline:30000', 'stop-accepting']);

  harness.finishRequests();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(harness.events, ['deadline:30000', 'stop-accepting', 'async-close-start']);

  harness.finishDatabase();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(harness.events, [
    'deadline:30000', 'stop-accepting', 'async-close-start', 'sync-close', 'deadline-cleared'
  ]);
});

test('shutdown deadline forces exit without closing databases under active requests', async () => {
  const harness = await createShutdownHarness();
  harness.signal('SIGTERM');
  await new Promise(resolve => setImmediate(resolve));
  harness.expireDeadline();
  assert.deepEqual(harness.events, [
    'deadline:30000',
    'stop-accepting',
    'Application shutdown exceeded 30 seconds; forcing process exit.',
    'exit:1'
  ]);
});

test('shutdown deadline also covers stalled database initialization', async () => {
  const harness = await createShutdownHarness({ stalledInitialization: true });
  harness.signal('SIGINT');
  harness.expireDeadline();
  assert.deepEqual(harness.events, [
    'deadline:30000',
    'Application shutdown exceeded 30 seconds; forcing process exit.',
    'exit:1'
  ]);
});

test('shutdown preserves databases if listener closure fails', async () => {
  const harness = await createShutdownHarness({ listenerFailure: true });
  harness.signal('SIGTERM');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(harness.events, [
    'deadline:30000',
    'stop-accepting',
    'Application shutdown failed.'
  ]);
});

test('shutdown waits for a disconnected client handler before closing databases', {
  timeout: 15000
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-drain-'));
  const socketPath = path.join(directory, 'server.sock');
  const serverPath = path.join(__dirname, '..', 'server.js');
  const preload = `
    const Module = require('node:module');
    const http = require('node:http');
    const originalLoad = Module._load;
    const originalListen = http.Server.prototype.listen;
    http.Server.prototype.listen = function () {
      this.once('listening', () => process.send('listening'));
      return originalListen.call(this, process.env.TEST_SOCKET);
    };
    Module._load = function(request, parent, isMain) {
      const loaded = originalLoad.call(this, request, parent, isMain);
      if (parent?.filename === process.env.TEST_SERVER && request === './src/async-database') {
        const factory = async (...args) => {
          const database = await loaded(...args);
          const close = database.close.bind(database);
          database.close = async () => {
            process.send('async-database-close');
            return close();
          };
          return database;
        };
        factory.resolveDatabaseConfig = loaded.resolveDatabaseConfig;
        return factory;
      }
      if (parent?.filename === process.env.TEST_SERVER && request === './src/db') {
        const close = loaded.close.bind(loaded);
        loaded.close = () => {
          process.send('sync-database-close');
          return close();
        };
      }
      if (parent?.filename === process.env.TEST_SERVER && request === 'express') {
        const express = (...args) => {
          const app = loaded(...args);
          const asyncHandler = require(process.env.TEST_ASYNC_HANDLER);
          app.use(asyncHandler(async (req, res, next) => {
            if (req.path !== '/api/health') return next();
            process.send('handler-start');
            await new Promise(resolve => {
              process.on('message', message => { if (message === 'release') resolve(); });
            });
            process.send('handler-end');
            next();
          }));
          return app;
        };
        Object.assign(express, loaded);
        return express;
      }
      return loaded;
    };
    require(process.env.TEST_SERVER);
  `;
  const child = spawn(process.execPath, ['-e', preload], {
    cwd: directory,
    env: {
      TMPDIR: directory,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      PORT: '0',
      DATABASE_PATH: path.join(directory, 'test.sqlite'),
      JWT_SECRET: randomBytes(32).toString('hex'),
      TEST_SERVER: serverPath,
      TEST_ASYNC_HANDLER: path.join(__dirname, '..', 'src', 'async-handler.js'),
      TEST_SOCKET: socketPath
    },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  });
  let output = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { output += chunk; });
  const messages = [];
  child.on('message', message => messages.push(message));
  const exit = once(child, 'exit');
  const waitFor = async message => {
    while (!messages.includes(message)) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`Child exited before ${message}: ${output}`);
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      if (child.connected) {
        child.send('release', () => {
          if (child.connected) child.disconnect();
        });
      }
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      try {
        await exit;
      } finally {
        clearTimeout(timer);
      }
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  await waitFor('listening');
  const req = http.request({ socketPath, path: '/api/health' });
  let requestError;
  req.on('error', error => { requestError = error; });
  req.end();
  await waitFor('handler-start');
  const closed = new Promise(resolve => req.once('close', resolve));
  req.destroy();
  await closed;
  if (requestError) assert.equal(requestError.code, 'ECONNRESET');
  child.kill('SIGTERM');
  child.kill('SIGINT');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(child.exitCode, null, output);
  assert.equal(messages.includes('async-database-close'), false);
  assert.equal(messages.includes('sync-database-close'), false);

  child.send('release');
  await waitFor('sync-database-close');
  assert.ok(messages.indexOf('handler-end') < messages.indexOf('async-database-close'));
  assert.ok(messages.indexOf('async-database-close') < messages.indexOf('sync-database-close'));
  assert.equal(messages.filter(message => message === 'async-database-close').length, 1);
  assert.equal(messages.filter(message => message === 'sync-database-close').length, 1);
  child.disconnect();
  assert.deepEqual(await exit, [0, null], output);
});

for (const [label, asyncReady, syncOpen, expectedStatus] of [
  ['both adapters healthy', true, true, 200],
  ['async adapter unavailable', false, true, 503],
  ['legacy connection closed', true, false, 503]
]) {
  test(`server readiness regression: ${label}`, () => {
    const preload = `
      const { EventEmitter } = require('node:events');
      const Module = require('node:module');
      const path = require('node:path');
      const serverPath = path.join(process.cwd(), 'server.js');
      const originalLoad = Module._load;
      const syncDatabase = { open: true, close() { this.open = false; } };
      const asyncDatabase = {
        ready: true,
        isReady() { return this.ready; },
        async close() { this.ready = false; }
      };
      let readinessHandler;
      let listener;
      Module._load = function(request, parent, isMain) {
        if (parent?.filename === serverPath && request === 'dotenv') return { config() {} };
        if (parent?.filename === serverPath && request === './src/db') return syncDatabase;
        if (parent?.filename === serverPath && request === './src/async-database') {
          const factory = async () => asyncDatabase;
          factory.resolveDatabaseConfig = () => ({ backend: 'sqlite' });
          return factory;
        }
        if (parent?.filename === serverPath && request === 'express') {
          const express = originalLoad.call(this, request, parent, isMain);
          const wrappedExpress = () => {
            const app = express();
            const get = app.get.bind(app);
            app.get = (route, ...handlers) => {
              if (route === '/api/ready') readinessHandler = handlers[0];
              return get(route, ...handlers);
            };
            app.listen = () => {
              listener = new EventEmitter();
              listener.listening = true;
              listener.address = () => ({ port: 0 });
              listener.close = callback => {
                listener.listening = false;
                callback();
              };
              queueMicrotask(() => listener.emit('listening'));
              return listener;
            };
            return app;
          };
          Object.assign(wrappedExpress, express);
          return wrappedExpress;
        }
        if (parent?.filename === serverPath && request === './src/auth') {
          return { createAuth: () => ({}), sanitizeUser() {}, AuthError: class AuthError extends Error {} };
        }
        if (parent?.filename === serverPath && request === './src/auth-rate-limit') {
          return { createAuthRateLimits: () => ({}) };
        }
        if (parent?.filename === serverPath && (
          request === './src/business' || request === './src/monetization'
        )) {
          const router = (_req, _res, next) => next();
          router.setSharedDatabase = () => {};
          return router;
        }
        if (parent?.filename === serverPath && request === './src/notifications') {
          return { logNotificationConfiguration() {} };
        }
        return originalLoad.call(this, request, parent, isMain);
      };
      require('./server');
      setImmediate(() => {
        asyncDatabase.ready = process.env.TEST_ASYNC_READY === 'true';
        syncDatabase.open = process.env.TEST_SYNC_OPEN === 'true';
        const response = {
          status(code) { this.statusCode = code; return this; },
          json(body) { this.body = body; }
        };
        readinessHandler({}, response);
        console.log('TEST_READINESS=' + JSON.stringify({
          status: response.statusCode,
          body: response.body
        }));
        process.emit('SIGTERM');
      });
    `;
    const result = spawnSync(process.execPath, ['-e', preload], {
      cwd: path.join(__dirname, '..'),
      env: {
        NODE_ENV: 'development',
        PROPINET_LOCAL_DEVELOPMENT: 'true',
        HOST: '127.0.0.1',
        TEST_ASYNC_READY: String(asyncReady),
        TEST_SYNC_OPEN: String(syncOpen)
      },
      encoding: 'utf8',
      timeout: 10000
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const output = result.stdout.match(/TEST_READINESS=(.*)/);
    assert.ok(output, result.stdout);
    assert.deepEqual(JSON.parse(output[1]), {
      status: expectedStatus,
      body: {
        ok: expectedStatus === 200,
        service: 'propinet-global-api',
        status: expectedStatus === 200 ? 'ready' : 'not_ready'
      }
    });
  });
}

test('server validates production database configuration before importing the database', () => {
  const preload = `
    const Module = require('node:module');
    const path = require('node:path');
    const serverPath = path.join(process.cwd(), 'server.js');
    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === serverPath && request === 'dotenv') {
        return { config() {} };
      }
      if (parent?.filename === serverPath && request === './src/db') {
        throw new Error('TEST_DATABASE_IMPORT_REACHED');
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    require('./server');
  `;
  const production = {
    NODE_ENV: 'production',
    JWT_SECRET: 'synthetic-jwt-secret-for-production-config-test',
    CORS_ORIGIN: 'https://propinet.example.test',
    ADMIN_EMAIL: 'admin@example.test',
    RESEND_API_KEY: 'synthetic-resend-key',
    EMAIL_FROM: 'Propinet <noreply@example.test>',
    TWILIO_ACCOUNT_SID: 'ACsyntheticaccount',
    TWILIO_AUTH_TOKEN: 'synthetic-twilio-token',
    TWILIO_FROM_NUMBER: '+12345678901'
  };
  const cases = [
    [{ ...production, DATABASE_PATH: '/test/unused.sqlite' }, /explicit DATABASE_BACKEND/],
    [{ ...production, DATABASE_BACKEND: 'sqlite' }, /DATABASE_PATH is required/],
    [{ ...production, DATABASE_BACKEND: 'sqlite', DATABASE_PATH: '' }, /DATABASE_PATH is required/],
    [{ ...production, DATABASE_BACKEND: 'sqlite', DATABASE_PATH: '   ' }, /persistent DATABASE_PATH/],
    [{ ...production, DATABASE_BACKEND: 'sqlite', DATABASE_PATH: ':memory:' }, /persistent DATABASE_PATH/],
    [{ ...production, NODE_ENV: '', DATABASE_PATH: '/test/unused.sqlite' }, /explicit DATABASE_BACKEND/],
    [{
      ...production,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      RENDER: 'production',
      DATABASE_PATH: '/test/unused.sqlite'
    }, /explicit DATABASE_BACKEND/],
    [{
      ...production,
      DATABASE_BACKEND: 'sqlite',
      DATABASE_PATH: '/test/unused.sqlite'
    }, /TEST_DATABASE_IMPORT_REACHED/],
    [{
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1'
    }, /TEST_DATABASE_IMPORT_REACHED/]
  ];

  for (const [environment, expected] of cases) {
    const result = spawnSync(process.execPath, ['-e', preload], {
      cwd: path.join(__dirname, '..'),
      env: environment,
      encoding: 'utf8',
      timeout: 10000
    });
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    if (!expected.test('TEST_DATABASE_IMPORT_REACHED')) {
      assert.doesNotMatch(result.stderr, /TEST_DATABASE_IMPORT_REACHED/);
    }
    assert.doesNotMatch(result.stdout, /API running on/);
  }
});

test('server passes validated production and local default configuration to the database factory', () => {
  const preload = `
    const Module = require('node:module');
    const path = require('node:path');
    const serverPath = path.join(process.cwd(), 'server.js');
    const originalLoad = Module._load;
    const database = {
      prepare() { return { run() {}, get() {}, all() { return []; } }; },
      transaction(callback) { return (...args) => callback(...args); },
      close() {}
    };
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === serverPath && request === 'dotenv') {
        return { config() {} };
      }
      if (parent?.filename === serverPath && request === './src/async-database') {
        const realFactory = originalLoad.call(this, request, parent, isMain);
        const factory = async environment => {
          console.log('TEST_DATABASE_CONFIG=' + JSON.stringify(realFactory.resolveDatabaseConfig(environment)));
          throw new Error('TEST_INITIALIZATION_STOPPED');
        };
        factory.resolveDatabaseConfig = realFactory.resolveDatabaseConfig;
        return factory;
      }
      if (request === './src/db' || (request === './db' && parent?.filename.includes(
        path.sep + 'src' + path.sep
      ))) return database;
      return originalLoad.call(this, request, parent, isMain);
    };
    require('./server');
  `;
  const cases = [
    [{
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1'
    }, path.join(__dirname, '..', 'data', 'propinet.db')],
    [{
      JWT_SECRET: 'synthetic-jwt-secret-for-production-config-test',
      CORS_ORIGIN: 'https://propinet.example.test',
      ADMIN_EMAIL: 'admin@example.test',
      RESEND_API_KEY: 'synthetic-resend-key',
      EMAIL_FROM: 'Propinet <noreply@example.test>',
      TWILIO_ACCOUNT_SID: 'ACsyntheticaccount',
      TWILIO_AUTH_TOKEN: 'synthetic-twilio-token',
      TWILIO_FROM_NUMBER: '+12345678901',
      DATABASE_BACKEND: 'sqlite',
      DATABASE_PATH: '/test/unused.sqlite'
    }, '/test/unused.sqlite']
  ];
  for (const [environment, filename] of cases) {
    const result = spawnSync(process.execPath, ['-e', preload], {
      cwd: path.join(__dirname, '..'),
      env: environment,
      encoding: 'utf8',
      timeout: 10000
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /TEST_INITIALIZATION_STOPPED/);
    const configuration = JSON.parse(result.stdout.match(/TEST_DATABASE_CONFIG=(.*)/)[1]);
    assert.deepEqual(configuration, { backend: 'sqlite', filename });
    assert.doesNotMatch(result.stdout, /API running on/);
  }
});

test('server refuses PostgreSQL startup until all application callers are integrated', () => {
  const databaseUrl = 'postgresql://test:test@127.0.0.1/propinet_test_disabled';
  const environment = {
    ...process.env,
    NODE_ENV: 'production',
    DATABASE_BACKEND: 'postgres',
    DATABASE_URL: databaseUrl,
    JWT_SECRET: 'synthetic-jwt-secret-for-postgres-guard-test',
    ADMIN_EMAIL: 'admin@example.test',
    ADMIN_PASSWORD: 'synthetic-admin-password-for-postgres-guard',
    CORS_ORIGIN: 'https://propinet.example.test',
    RESEND_API_KEY: 'synthetic-resend-key',
    EMAIL_FROM: 'Propinet <noreply@propinet.example.test>',
    TWILIO_ACCOUNT_SID: 'ACsyntheticaccount',
    TWILIO_AUTH_TOKEN: 'synthetic-twilio-token',
    TWILIO_FROM_NUMBER: '+12345678901'
  };
  for (const name of [
    'LOCAL_POSTGRES_URL',
    'LOCAL_POSTGRES_DATABASE',
    'LOCAL_POSTGRES_SCHEMA',
    'LOCAL_POSTGRES_ENABLED'
  ]) {
    delete environment[name];
  }

  const result = spawnSync(process.execPath, ['-e', "require('./server')"], {
    cwd: path.join(__dirname, '..'),
    env: environment,
    encoding: 'utf8'
  });
  const output = `${result.stdout}${result.stderr}`;

  assert.notEqual(result.status, 0);
  assert.match(output, /PostgreSQL application startup is unavailable/);
  assert.equal(output.includes(databaseUrl), false);
  assert.equal(output.includes('API running on'), false);
});

test('server closes the synchronous SQLite connection when async startup fails', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-startup-failure-'));
  const databasePath = path.join(directory, 'startup.sqlite');
  const closeMarkerPath = path.join(directory, 'database-closed');
  const serverPath = path.join(process.cwd(), 'server.js');
  const environment = {
    ...process.env,
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1',
    PORT: '0',
    DATABASE_PATH: databasePath,
    JWT_SECRET: randomBytes(32).toString('hex'),
    TEST_DATABASE_CLOSE_MARKER: closeMarkerPath
  };
  for (const name of [
    'DATABASE_BACKEND',
    'DATABASE_URL',
    'LOCAL_POSTGRES_URL',
    'LOCAL_POSTGRES_DATABASE',
    'LOCAL_POSTGRES_SCHEMA',
    'LOCAL_POSTGRES_ENABLED'
  ]) {
    delete environment[name];
  }

  const preload = `
    const Module = require('node:module');
    const path = require('node:path');
    const originalLoad = Module._load;
    const serverPath = path.join(process.cwd(), 'server.js');
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === serverPath && request === './src/async-database') {
        const failInitialization = async () => {
          throw new Error('synthetic async database initialization failure');
        };
        failInitialization.resolveDatabaseConfig = () => ({ backend: 'sqlite' });
        return failInitialization;
      }
      if (parent?.filename === serverPath && request === './src/db') {
        const database = originalLoad.call(this, request, parent, isMain);
        const close = database.close.bind(database);
        database.close = () => {
          require('node:fs').writeFileSync(process.env.TEST_DATABASE_CLOSE_MARKER, 'closed');
          return close();
        };
        return database;
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    require('./server');
  `;
  try {
    const result = spawnSync(process.execPath, ['-e', preload], {
      cwd: path.join(__dirname, '..'),
      env: environment,
      encoding: 'utf8',
      timeout: 10000
    });
    const output = `${result.stdout}${result.stderr}`;
    assert.ifError(result.error);
    assert.equal(result.status, 1, output);
    assert.match(output, /synthetic async database initialization failure/);
    assert.equal(output.includes('API running on'), false);
    assert.equal(fs.readFileSync(closeMarkerPath, 'utf8'), 'closed');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('server does not listen until asynchronous SQLite initialization completes', {
  timeout: 15000
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-delayed-startup-'));
  const databasePath = path.join(directory, 'delayed.sqlite');
  const initializingPath = path.join(directory, 'initializing');
  const releasePath = path.join(directory, 'release');
  const port = await getAvailablePort();
  const environment = {
    ...process.env,
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1',
    PORT: String(port),
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: databasePath,
    JWT_SECRET: randomBytes(32).toString('hex'),
    TEST_DATABASE_INITIALIZING_MARKER: initializingPath,
    TEST_DATABASE_RELEASE_MARKER: releasePath
  };
  for (const name of [
    'DATABASE_URL',
    'LOCAL_POSTGRES_URL',
    'LOCAL_POSTGRES_DATABASE',
    'LOCAL_POSTGRES_SCHEMA',
    'LOCAL_POSTGRES_ENABLED'
  ]) {
    delete environment[name];
  }

  const preload = `
    const fs = require('node:fs');
    const Module = require('node:module');
    const path = require('node:path');
    const serverPath = path.join(process.cwd(), 'server.js');
    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === serverPath && request === './src/async-database') {
        const createDatabase = originalLoad.call(this, request, parent, isMain);
        const AsyncSqliteDatabase = require('./src/sqlite-async-database');
        class DelayedSqliteDatabase extends AsyncSqliteDatabase {
          async initialize() {
            fs.writeFileSync(process.env.TEST_DATABASE_INITIALIZING_MARKER, 'started');
            while (!fs.existsSync(process.env.TEST_DATABASE_RELEASE_MARKER)) {
              await new Promise(resolve => setTimeout(resolve, 10));
            }
            return super.initialize();
          }
        }
        const delayedFactory = (environment, options) => createDatabase(environment, {
          ...options,
          SqliteDatabaseClass: DelayedSqliteDatabase
        });
        delayedFactory.resolveDatabaseConfig = createDatabase.resolveDatabaseConfig;
        return delayedFactory;
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    require('./server');
  `;
  const child = spawn(process.execPath, ['-e', preload], {
    cwd: path.join(__dirname, '..'),
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      fs.writeFileSync(releasePath, 'release');
      child.kill('SIGTERM');
      await Promise.race([
        once(child, 'exit'),
        new Promise(resolve => {
          const timeout = setTimeout(resolve, 5000);
          timeout.unref();
        })
      ]);
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  for (let attempt = 0; attempt < 150 && !fs.existsSync(initializingPath); attempt += 1) {
    if (child.exitCode !== null) assert.fail(`Server exited during initialization: ${output}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(fs.existsSync(initializingPath), `Database initialization did not start: ${output}`);
  assert.equal(output.includes('API running on'), false);
  await assert.rejects(request(port, '/api/health'), /ECONNREFUSED/);
  await assert.rejects(request(port, '/api/ready'), /ECONNREFUSED/);

  fs.writeFileSync(releasePath, 'release');
  for (let attempt = 0; attempt < 150 && !output.includes('API running on'); attempt += 1) {
    if (child.exitCode !== null) assert.fail(`Server exited before listening: ${output}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.match(output, /API running on/);
  assert.equal((await request(port, '/api/health')).status, 200);

  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const exitResult = await Promise.race([
    exited,
    new Promise(resolve => {
      const timeout = setTimeout(() => resolve(null), 5000);
      timeout.unref();
    })
  ]);
  assert.ok(exitResult, `Server did not exit after SIGTERM: ${output}`);
  assert.deepEqual(exitResult, [0, null], output);
});

test('shutdown signals during pending database initialization defer cleanup and deduplicate', {
  timeout: 15000
}, async t => {
  const preload = `
    const Module = require('node:module');
    const path = require('node:path');
    const originalLoad = Module._load;
    const state = {
      listenCalls: 0,
      asyncCloseCalls: 0,
      syncCloseCalls: 0
    };
    const syncDatabase = {
      open: true,
      prepare() {
        return {
          all() { return []; },
          get() { return undefined; },
          run() { return { changes: 1, lastInsertRowid: 1 }; }
        };
      },
      transaction(callback) {
        return (...args) => callback(...args);
      },
      close() {
        state.syncCloseCalls += 1;
        process.send({ type: 'sync-database-closed' });
      }
    };
    let resolveInitialization;
    let terminationHandler;
    process.on = new Proxy(process.on, {
      apply(target, thisArg, [event, listener]) {
        if (event !== 'SIGTERM') {
          return Reflect.apply(target, thisArg, [event, listener]);
        }
        terminationHandler = (...args) => {
          process.send({ type: 'signal-handler-entered' });
          return listener(...args);
        };
        return Reflect.apply(target, thisArg, [event, terminationHandler]);
      }
    });
    process.on('message', message => {
      if (message.type === 'invoke-sigterm') {
        terminationHandler?.();
        process.send({ type: 'signal-invoked' });
      } else if (message.type === 'resolve-initialization') {
        resolveInitialization?.({
          isReady: () => true,
          async close() {
            state.asyncCloseCalls += 1;
            process.send({ type: 'async-database-closed' });
          },
          async query() { return { rows: [], rowCount: 0 }; },
          async get() {},
          async all() { return []; },
          async run() {},
          async exec() {},
          async execScript() {},
          async transaction(callback) { return callback(this); }
        });
      } else if (message.type === 'snapshot') {
        process.send({ type: 'snapshot', ...state });
      }
    });
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === path.join(process.cwd(), 'server.js')
          && request === './src/async-database') {
        const factory = () => {
          process.send({ type: 'initialization-started' });
          return new Promise(resolve => { resolveInitialization = resolve; });
        };
        factory.resolveDatabaseConfig = () => ({ backend: 'sqlite' });
        return factory;
      }
      if (request === './src/db' || (request === './db' && parent?.filename.includes(
        path.sep + 'src' + path.sep
      ))) {
        return syncDatabase;
      }
      if (parent?.filename === path.join(process.cwd(), 'server.js') && request === 'express') {
        const express = originalLoad.call(this, request, parent, isMain);
        const wrappedExpress = (...args) => {
          const app = express(...args);
          const listen = app.listen.bind(app);
          app.listen = (...listenArgs) => {
            state.listenCalls += 1;
            process.send({ type: 'http-listen-called' });
            return listen(...listenArgs);
          };
          return app;
        };
        Object.assign(wrappedExpress, express);
        return wrappedExpress;
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    require('./server');
  `;
  const child = spawn(process.execPath, ['-e', preload], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      PORT: '0',
      DATABASE_BACKEND: 'sqlite',
      DATABASE_PATH: ':memory:',
      JWT_SECRET: randomBytes(32).toString('hex')
    },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  });
  let output = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { output += chunk; });
  const messages = [];
  const messageWaiters = [];
  child.on('message', message => {
    const waiterIndex = messageWaiters.findIndex(waiter => waiter.type === message.type);
    if (waiterIndex === -1) {
      messages.push(message);
      return;
    }
    messageWaiters.splice(waiterIndex, 1)[0].resolve(message);
  });
  const childExit = once(child, 'exit');
  child.on('exit', () => {
    for (const waiter of messageWaiters.splice(0)) {
      waiter.reject(new Error(`Server child exited before ${waiter.type}: ${output}`));
    }
  });
  const waitFor = type => {
    const messageIndex = messages.findIndex(message => message.type === type);
    if (messageIndex !== -1) return Promise.resolve(messages.splice(messageIndex, 1)[0]);
    return new Promise((resolve, reject) => messageWaiters.push({ type, resolve, reject }));
  };
  t.after(async () => {
    if (child.connected) {
      child.send({ type: 'resolve-initialization' });
      child.send({ type: 'invoke-sigterm' });
      child.disconnect();
    }
    await Promise.race([
      childExit,
      new Promise(resolve => {
        const timeout = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
          resolve();
        }, 5000);
        timeout.unref();
      })
    ]);
  });

  await waitFor('initialization-started');
  assert.equal(child.kill('SIGTERM'), true);
  await waitFor('signal-handler-entered');

  child.send({ type: 'invoke-sigterm' });
  await waitFor('signal-handler-entered');
  await waitFor('signal-invoked');
  child.send({ type: 'invoke-sigterm' });
  await waitFor('signal-handler-entered');
  await waitFor('signal-invoked');
  child.send({ type: 'snapshot' });
  assert.deepEqual(await waitFor('snapshot'), {
    type: 'snapshot',
    listenCalls: 0,
    asyncCloseCalls: 0,
    syncCloseCalls: 0
  });

  child.send({ type: 'resolve-initialization' });
  await waitFor('async-database-closed');
  await waitFor('sync-database-closed');
  child.send({ type: 'invoke-sigterm' });
  await waitFor('signal-handler-entered');
  await waitFor('signal-invoked');
  child.send({ type: 'snapshot' });
  assert.deepEqual(await waitFor('snapshot'), {
    type: 'snapshot',
    listenCalls: 0,
    asyncCloseCalls: 1,
    syncCloseCalls: 1
  });

  child.disconnect();
  assert.deepEqual(await childExit, [0, null], output);
});

for (const { signals, label } of [
  { signals: ['SIGINT'], label: 'first SIGINT' },
  { signals: ['SIGTERM'], label: 'first SIGTERM' },
  { signals: ['SIGINT', 'SIGINT'], label: 'repeated SIGINT' },
  { signals: ['SIGTERM', 'SIGTERM'], label: 'repeated SIGTERM' },
  { signals: ['SIGINT', 'SIGTERM'], label: 'mixed SIGINT then SIGTERM' },
  { signals: ['SIGTERM', 'SIGINT'], label: 'mixed SIGTERM then SIGINT' }
]) {
  test(`server completes graceful shutdown after ${label} during initialization`, {
    timeout: 15000
  }, async t => {
    const preload = `
      const Module = require('node:module');
      const path = require('node:path');
      const originalLoad = Module._load;
      const originalOn = process.on.bind(process);
      const state = {
        listenCalls: 0,
        asyncCloseCalls: 0,
        syncCloseCalls: 0,
        signalCalls: []
      };
      const syncDatabase = {
        open: true,
        prepare() {
          return {
            all() { return []; },
            get() { return undefined; },
            run() { return { changes: 1, lastInsertRowid: 1 }; }
          };
        },
        transaction(callback) {
          return (...args) => callback(...args);
        },
        close() {
          state.syncCloseCalls += 1;
          process.send({ type: 'sync-database-closed' });
        }
      };
      process.on = function(event, listener) {
        if (event === 'SIGINT' || event === 'SIGTERM') {
          return originalOn(event, (...args) => {
            state.signalCalls.push(event);
            process.send({ type: 'signal-received', signal: event });
            return listener(...args);
          });
        }
        return originalOn(event, listener);
      };
      let resolveInitialization;
      process.on('message', message => {
        if (message.type === 'resolve-initialization') {
          resolveInitialization?.({
            isReady: () => true,
            async close() {
              state.asyncCloseCalls += 1;
              process.send({ type: 'async-database-closed' });
            },
            async query() { return { rows: [], rowCount: 0 }; },
            async get() {},
            async all() { return []; },
            async run() {},
            async exec() {},
            async execScript() {},
            async transaction(callback) { return callback(this); }
          });
        } else if (message.type === 'snapshot') {
          process.send({ type: 'snapshot', ...state });
        }
      });
      Module._load = function(request, parent, isMain) {
        if (parent?.filename === path.join(process.cwd(), 'server.js')
            && request === 'dotenv') {
          return { config() {} };
        }
        if (parent?.filename === path.join(process.cwd(), 'server.js')
            && request === './src/async-database') {
          const factory = () => {
            process.send({ type: 'initialization-started' });
            return new Promise(resolve => { resolveInitialization = resolve; });
          };
          factory.resolveDatabaseConfig = () => ({ backend: 'sqlite' });
          return factory;
        }
        if (request === './src/db' || (request === './db' && parent?.filename.includes(
          path.sep + 'src' + path.sep
        ))) {
          return syncDatabase;
        }
        if (parent?.filename === path.join(process.cwd(), 'server.js')
            && request === 'express') {
          const express = originalLoad.call(this, request, parent, isMain);
          const wrappedExpress = (...args) => {
            const app = express(...args);
            const listen = app.listen.bind(app);
            app.listen = (...listenArgs) => {
              state.listenCalls += 1;
              process.send({ type: 'http-listen-called' });
              return listen(...listenArgs);
            };
            return app;
          };
          Object.assign(wrappedExpress, express);
          return wrappedExpress;
        }
        return originalLoad.call(this, request, parent, isMain);
      };
      require('./server');
    `;
    const environment = {
      ...process.env,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      PORT: '0',
      DATABASE_BACKEND: 'sqlite',
      DATABASE_PATH: ':memory:',
      JWT_SECRET: randomBytes(32).toString('hex')
    };
    for (const name of [
      'DATABASE_URL',
      'LOCAL_POSTGRES_URL',
      'LOCAL_POSTGRES_DATABASE',
      'LOCAL_POSTGRES_SCHEMA',
      'LOCAL_POSTGRES_ENABLED'
    ]) {
      delete environment[name];
    }

    const child = spawn(process.execPath, ['-e', preload], {
      cwd: path.join(__dirname, '..'),
      env: environment,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    });
    let output = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { output += chunk; });
    const messages = [];
    const messageWaiters = [];
    child.on('message', message => {
      const waiterIndex = messageWaiters.findIndex(waiter => waiter.type === message.type);
      if (waiterIndex === -1) {
        messages.push(message);
        return;
      }
      messageWaiters.splice(waiterIndex, 1)[0].resolve(message);
    });
    const childExit = once(child, 'exit');
    child.on('exit', () => {
      for (const waiter of messageWaiters.splice(0)) {
        waiter.reject(new Error(`Server child exited before ${waiter.type}: ${output}`));
      }
    });
    const waitFor = type => {
      const messageIndex = messages.findIndex(message => message.type === type);
      if (messageIndex !== -1) return Promise.resolve(messages.splice(messageIndex, 1)[0]);
      return new Promise((resolve, reject) => messageWaiters.push({ type, resolve, reject }));
    };
    const waitForSignalOrExit = async expectedSignal => {
      const result = await Promise.race([
        waitFor('signal-received'),
        childExit.then(exit => ({ type: 'exit', exit }))
      ]);
      assert.equal(result.type, 'signal-received', `Process exited on ${expectedSignal}: ${output}`);
      assert.equal(result.signal, expectedSignal);
    };
    t.after(async () => {
      if (child.connected) {
        child.send({ type: 'resolve-initialization' });
        child.disconnect();
      }
      await Promise.race([
        childExit,
        new Promise(resolve => {
          const timeout = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
            resolve();
          }, 5000);
          timeout.unref();
        })
      ]);
    });

    await waitFor('initialization-started');
    for (const [index, signal] of signals.entries()) {
      assert.equal(child.kill(signal), true);
      await waitForSignalOrExit(signal);
      child.send({ type: 'snapshot' });
      assert.deepEqual(await waitFor('snapshot'), {
        type: 'snapshot',
        listenCalls: 0,
        asyncCloseCalls: 0,
        syncCloseCalls: 0,
        signalCalls: signals.slice(0, index + 1)
      });
    }

    child.send({ type: 'resolve-initialization' });
    await waitFor('async-database-closed');
    await waitFor('sync-database-closed');
    child.send({ type: 'snapshot' });
    assert.deepEqual(await waitFor('snapshot'), {
      type: 'snapshot',
      listenCalls: 0,
      asyncCloseCalls: 1,
      syncCloseCalls: 1,
      signalCalls: signals
    });

    child.disconnect();
    assert.deepEqual(await childExit, [0, null], output);
  });
}

test('server injects one owned async database instance and closes both adapters on shutdown', {
  timeout: 15000
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-database-owner-'));
  const databasePath = path.join(directory, 'owned.sqlite');
  const metricsPath = path.join(directory, 'lifecycle.json');
  const serverPath = path.join(process.cwd(), 'server.js');
  const environment = {
    ...process.env,
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1',
    PORT: '0',
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: databasePath,
    JWT_SECRET: randomBytes(32).toString('hex'),
    TEST_DATABASE_LIFECYCLE_METRICS: metricsPath,
    TEST_DATABASE_UNAVAILABLE_MARKER: path.join(directory, 'database-unavailable')
  };
  for (const name of [
    'DATABASE_URL',
    'LOCAL_POSTGRES_URL',
    'LOCAL_POSTGRES_DATABASE',
    'LOCAL_POSTGRES_SCHEMA',
    'LOCAL_POSTGRES_ENABLED'
  ]) {
    delete environment[name];
  }

  const preload = `
    const fs = require('node:fs');
    const Module = require('node:module');
    const path = require('node:path');
    const serverPath = path.join(process.cwd(), 'server.js');
    const originalLoad = Module._load;
    const state = {
      asyncFactoryCalls: 0,
      asyncCloseCalls: 0,
      syncCloseCalls: 0,
      authInjected: [],
      rateLimitInjected: [],
      businessInjected: [],
      monetizationInjected: []
    };
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === serverPath && request === './src/async-database') {
        const createDatabase = originalLoad.call(this, request, parent, isMain);
        const ownedFactory = async (...args) => {
          state.asyncFactoryCalls += 1;
          const database = await createDatabase(...args);
          state.asyncDatabase = database;
          state.databaseReadyAtStartup = database.isReady();
          database.isReady = () => !fs.existsSync(process.env.TEST_DATABASE_UNAVAILABLE_MARKER);
          const close = database.close.bind(database);
          database.close = async () => {
            state.asyncCloseCalls += 1;
            return close();
          };
          return database;
        };
        ownedFactory.resolveDatabaseConfig = createDatabase.resolveDatabaseConfig;
        return ownedFactory;
      }
      if (parent?.filename === serverPath && request === './src/db') {
        const database = originalLoad.call(this, request, parent, isMain);
        const close = database.close.bind(database);
        database.close = () => {
          state.syncCloseCalls += 1;
          return close();
        };
        return database;
      }
      if (parent?.filename === serverPath && request === './src/auth') {
        const auth = originalLoad.call(this, request, parent, isMain);
        return {
          ...auth,
          createAuth(database) {
            state.authInjected.push(database === state.asyncDatabase);
            return auth.createAuth(database);
          }
        };
      }
      if (parent?.filename === serverPath && request === './src/auth-rate-limit') {
        const rateLimits = originalLoad.call(this, request, parent, isMain);
        return {
          ...rateLimits,
          createAuthRateLimits(database) {
            state.rateLimitInjected.push(database === state.asyncDatabase);
            return rateLimits.createAuthRateLimits(database);
          }
        };
      }
      if (
        parent?.filename === serverPath
        && (request === './src/business' || request === './src/monetization')
      ) {
        const router = originalLoad.call(this, request, parent, isMain);
        const property = request === './src/business' ? 'businessInjected' : 'monetizationInjected';
        const setSharedDatabase = router.setSharedDatabase.bind(router);
        router.setSharedDatabase = database => {
          state[property].push(database === state.asyncDatabase);
          return setSharedDatabase(database);
        };
        return router;
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    process.on('exit', () => {
      fs.writeFileSync(process.env.TEST_DATABASE_LIFECYCLE_METRICS, JSON.stringify(state));
    });
    require('./server');
  `;
  const child = spawn(process.execPath, ['-e', preload], {
    cwd: path.join(__dirname, '..'),
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([
        once(child, 'exit'),
        new Promise(resolve => {
          const timeout = setTimeout(resolve, 5000);
          timeout.unref();
        })
      ]);
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  for (let attempt = 0; attempt < 100 && child.exitCode === null; attempt += 1) {
    if (output.includes('API running on')) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.match(output, /API running on/);
  const listeningPort = Number(output.match(/API running on http:\/\/localhost:(\d+)/)?.[1]);
  const health = await request(listeningPort, '/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, {
    ok: true,
    service: 'propinet-global-api',
    timestamp: health.body.timestamp
  });
  assert.equal(Number.isNaN(Date.parse(health.body.timestamp)), false);
  const ready = await request(listeningPort, '/api/ready');
  assert.equal(ready.status, 200);
  assert.deepEqual(ready.body, {
    ok: true,
    service: 'propinet-global-api',
    status: 'ready'
  });
  fs.writeFileSync(environment.TEST_DATABASE_UNAVAILABLE_MARKER, 'unavailable');
  const unavailable = await request(listeningPort, '/api/ready');
  assert.equal(unavailable.status, 503);
  assert.deepEqual(unavailable.body, {
    ok: false,
    service: 'propinet-global-api',
    status: 'not_ready'
  });
  assert.equal((await request(listeningPort, '/api/health')).status, 200);
  fs.rmSync(environment.TEST_DATABASE_UNAVAILABLE_MARKER);
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const exitResult = await Promise.race([
    exited,
    new Promise(resolve => {
      const timeout = setTimeout(() => resolve(null), 5000);
      timeout.unref();
    })
  ]);
  assert.ok(exitResult, `Server did not exit after SIGTERM: ${output}`);
  assert.deepEqual(exitResult, [0, null], output);

  const lifecycle = JSON.parse(fs.readFileSync(metricsPath, 'utf8'));
  assert.equal(lifecycle.asyncFactoryCalls, 1);
  assert.equal(lifecycle.databaseReadyAtStartup, true);
  assert.equal(lifecycle.asyncCloseCalls, 1);
  assert.equal(lifecycle.syncCloseCalls, 1);
  assert.deepEqual(lifecycle.authInjected, [true]);
  assert.deepEqual(lifecycle.rateLimitInjected, [true]);
  assert.deepEqual(lifecycle.businessInjected, [true]);
  assert.deepEqual(lifecycle.monetizationInjected, [true]);
});

test('readiness returns unavailable for a request completing during shutdown', {
  timeout: 15000
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-readiness-shutdown-'));
  const databasePath = path.join(directory, 'shutdown.sqlite');
  const requestStartedPath = path.join(directory, 'readiness-request-started');
  const releaseRequestPath = path.join(directory, 'release-readiness-request');
  const environment = {
    ...process.env,
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1',
    PORT: '0',
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: databasePath,
    JWT_SECRET: randomBytes(32).toString('hex'),
    TEST_READINESS_REQUEST_STARTED: requestStartedPath,
    TEST_READINESS_REQUEST_RELEASE: releaseRequestPath
  };
  for (const name of [
    'DATABASE_URL',
    'LOCAL_POSTGRES_URL',
    'LOCAL_POSTGRES_DATABASE',
    'LOCAL_POSTGRES_SCHEMA',
    'LOCAL_POSTGRES_ENABLED'
  ]) {
    delete environment[name];
  }

  const preload = `
    const fs = require('node:fs');
    const Module = require('node:module');
    const path = require('node:path');
    const serverPath = path.join(process.cwd(), 'server.js');
    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
      if (parent?.filename === serverPath && request === 'express') {
        const express = originalLoad.call(this, request, parent, isMain);
        const wrappedExpress = (...args) => {
          const app = express(...args);
          const use = app.use.bind(app);
          let gateInstalled = false;
          app.use = (...middleware) => {
            if (!gateInstalled) {
              gateInstalled = true;
              use(async (req, res, next) => {
                if (req.path === '/api/ready') {
                  fs.writeFileSync(process.env.TEST_READINESS_REQUEST_STARTED, 'started');
                  while (!fs.existsSync(process.env.TEST_READINESS_REQUEST_RELEASE)) {
                    await new Promise(resolve => setTimeout(resolve, 10));
                  }
                }
                next();
              });
            }
            return use(...middleware);
          };
          return app;
        };
        Object.assign(wrappedExpress, express);
        return wrappedExpress;
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    require('./server');
  `;
  const child = spawn(process.execPath, ['-e', preload], {
    cwd: path.join(__dirname, '..'),
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      fs.writeFileSync(releaseRequestPath, 'release');
      child.kill('SIGTERM');
      await Promise.race([
        once(child, 'exit'),
        new Promise(resolve => {
          const timeout = setTimeout(resolve, 5000);
          timeout.unref();
        })
      ]);
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  for (let attempt = 0; attempt < 100 && !output.includes('API running on'); attempt += 1) {
    if (child.exitCode !== null) assert.fail(`Server exited before listening: ${output}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.match(output, /API running on/);
  const listeningPort = Number(output.match(/API running on http:\/\/localhost:(\d+)/)?.[1]);
  const readinessResponse = request(listeningPort, '/api/ready');
  for (let attempt = 0; attempt < 100 && !fs.existsSync(requestStartedPath); attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(fs.existsSync(requestStartedPath), `Readiness request did not reach the server: ${output}`);

  child.kill('SIGTERM');
  await new Promise(resolve => setTimeout(resolve, 25));
  fs.writeFileSync(releaseRequestPath, 'release');
  const response = await readinessResponse;
  assert.equal(response.status, 503);
  assert.deepEqual(response.body, {
    ok: false,
    service: 'propinet-global-api',
    status: 'not_ready'
  });
  const exited = await Promise.race([
    once(child, 'exit'),
    new Promise(resolve => {
      const timeout = setTimeout(() => resolve(null), 5000);
      timeout.unref();
    })
  ]);
  assert.ok(exited, `Server did not exit after SIGTERM: ${output}`);
  assert.deepEqual(exited, [0, null], output);
});

test('server auth routes use injected async SQLite services and preserve authentication behavior', {
  timeout: 30000
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-auth-server-'));
  const databasePath = path.join(directory, 'auth.sqlite');
  const jwtSecret = randomBytes(32).toString('hex');
  const environment = {
    ...process.env,
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1',
    PORT: '0',
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: databasePath,
    JWT_SECRET: jwtSecret
  };
  for (const name of [
    'DATABASE_URL',
    'LOCAL_POSTGRES_URL',
    'LOCAL_POSTGRES_DATABASE',
    'LOCAL_POSTGRES_SCHEMA',
    'LOCAL_POSTGRES_ENABLED'
  ]) {
    delete environment[name];
  }

  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { output += chunk; });

  let port;
  for (let attempt = 0; attempt < 150 && !port; attempt += 1) {
    if (child.exitCode !== null) {
      assert.fail(`Server exited before starting: ${output}`);
    }
    const match = output.match(/API running on http:\/\/localhost:(\d+)/);
    if (match) {
      port = Number(match[1]);
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(port, `Server did not start: ${output}`);

  const listings = await request(port, '/api/listings');
  assert.equal(listings.status, 200);
  assert.ok(listings.body.listings.length > 0);
  const activeListing = listings.body.listings[0];
  const listingDetail = await request(port, `/api/listings/${activeListing.id}`);
  assert.equal(listingDetail.status, 200);
  assert.deepEqual(listingDetail.body.listing, activeListing);
  assert.equal((await request(port, '/api/listings/not-an-id')).status, 400);
  assert.equal((await request(port, '/api/listings/999999999')).status, 404);
  assert.equal((await request(port, '/api/saved-listings')).status, 401);
  assert.equal((await request(port, '/api/messages')).status, 401);
  assert.equal((await request(port, '/api/admin/dashboard')).status, 401);
  assert.equal((await request(port, '/api/investor-alerts')).status, 401);
  assert.equal((await request(port, '/api/investment-orders')).status, 401);
  assert.ok(listings.body.listings[1], 'A second active listing is needed to verify user isolation.');

  const registration = await request(port, '/api/auth/register', {
    method: 'POST',
    body: {
      name: 'API User',
      email: 'api-user@example.test',
      password: 'secure-password'
    }
  });
  assert.equal(registration.status, 201);
  assert.equal(Object.hasOwn(registration.body.user, 'password_hash'), false);

  const knownReset = await request(port, '/api/auth/password-reset/request', {
    method: 'POST', body: { email: 'api-user@example.test' }
  });
  const unknownReset = await request(port, '/api/auth/password-reset/request', {
    method: 'POST', body: { email: 'missing@example.test' }
  });
  assert.equal(knownReset.status, 200);
  assert.deepEqual(knownReset.body, unknownReset.body);
  assert.equal((await request(port, '/api/auth/password-reset/confirm', {
    method: 'POST', body: { token: 'a'.repeat(64), newPassword: 'new-password' }
  })).status, 400);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.equal((await request(port, '/api/auth/password-reset/request', {
      method: 'POST', body: { email: 'missing@example.test' }
    })).status, 200);
  }
  assert.equal((await request(port, '/api/auth/password-reset/request', {
    method: 'POST', body: { email: 'missing@example.test' }
  })).status, 429);

  const passwordRegistration = await request(port, '/api/auth/register', {
    method: 'POST',
    body: { name: 'Password User', email: 'password-user@example.test', password: 'original-password' }
  });
  assert.equal(passwordRegistration.status, 201);
  const passwordToken = passwordRegistration.body.token;
  assert.equal((await request(port, '/api/auth/password', {
    method: 'POST', body: { currentPassword: 'original-password', newPassword: 'new-password' }
  })).status, 401);
  assert.equal((await request(port, '/api/auth/password', {
    method: 'POST', token: passwordToken,
    body: { currentPassword: 'wrong-password', newPassword: 'new-password' }
  })).status, 401);
  assert.equal((await request(port, '/api/auth/password', {
    method: 'POST', token: passwordToken,
    body: { currentPassword: 'original-password', newPassword: 'é'.repeat(513) }
  })).status, 400);
  assert.equal((await request(port, '/api/auth/me', { token: passwordToken })).status, 200);
  assert.equal((await request(port, '/api/auth/password', {
    method: 'POST', token: passwordToken,
    body: { currentPassword: 'original-password', newPassword: 'é'.repeat(37) }
  })).status, 200);
  assert.equal((await request(port, '/api/auth/me', { token: passwordToken })).status, 401);
  assert.equal((await request(port, '/api/auth/login', {
    method: 'POST', body: { email: 'password-user@example.test', password: 'original-password' }
  })).status, 401);
  const passwordLogin = await request(port, '/api/auth/login', {
    method: 'POST', body: { email: 'password-user@example.test', password: 'é'.repeat(37) }
  });
  assert.equal(passwordLogin.status, 200);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await request(port, '/api/auth/password', {
      method: 'POST', token: passwordLogin.body.token,
      body: { email: `spoof-${attempt}@example.test`, currentPassword: 'wrong-password', newPassword: 'new-password' }
    })).status, 401);
  }
  assert.equal((await request(port, '/api/auth/password', {
    method: 'POST', token: passwordLogin.body.token,
    body: { currentPassword: 'é'.repeat(37), newPassword: 'new-password' }
  })).status, 429);

  const cleanupDatabase = new Database(databasePath);
  const cleanupListings = new Map();
  try {
    const insertListing = cleanupDatabase.prepare(`
      INSERT INTO listings (title, type, location, description, status, is_featured, owner_id)
      VALUES (?, 'sale', 'Cleanup test location', 'Isolated expiry-cleanup fixture.', 'active', 1, ?)
    `);
    const insertTransaction = cleanupDatabase.prepare(`
      INSERT INTO billing_transactions (reference, user_id, type, amount, description)
      VALUES (?, ?, 'featured_ad', 1, 'Isolated listing cleanup fixture.')
    `);
    const insertCampaign = cleanupDatabase.prepare(`
      INSERT INTO ad_campaigns
        (user_id, listing_id, advertisement_type, status, starts_at, ends_at, transaction_id)
      VALUES (?, ?, 'property', 'active', ?, ?, ?)
    `);
    for (const title of ['Expired featured listing', 'Still featured listing']) {
      const listing = insertListing.run(title, registration.body.user.id);
      cleanupListings.set(title, Number(listing.lastInsertRowid));
    }

    const expiredOnlyTransaction = insertTransaction.run(
      'PG-CLEANUP-EXPIRED-ONLY',
      registration.body.user.id
    );
    insertCampaign.run(
      registration.body.user.id,
      cleanupListings.get('Expired featured listing'),
      '2000-01-01T00:00:00.000Z',
      '2001-01-01T00:00:00.000Z',
      expiredOnlyTransaction.lastInsertRowid
    );

    const expiredWithActiveTransaction = insertTransaction.run(
      'PG-CLEANUP-EXPIRED-WITH-ACTIVE',
      registration.body.user.id
    );
    insertCampaign.run(
      registration.body.user.id,
      cleanupListings.get('Still featured listing'),
      '2000-01-01T00:00:00.000Z',
      '2001-01-01T00:00:00.000Z',
      expiredWithActiveTransaction.lastInsertRowid
    );
    const activeTransaction = insertTransaction.run(
      'PG-CLEANUP-ACTIVE',
      registration.body.user.id
    );
    insertCampaign.run(
      registration.body.user.id,
      cleanupListings.get('Still featured listing'),
      '2999-01-01T00:00:00.000Z',
      '2999-02-01T00:00:00.000Z',
      activeTransaction.lastInsertRowid
    );
  } finally {
    cleanupDatabase.close();
  }

  const listingsAfterExpiryCleanup = await request(port, '/api/listings');
  assert.equal(listingsAfterExpiryCleanup.status, 200);
  assert.equal(
    listingsAfterExpiryCleanup.body.listings.find(({ title }) => title === 'Expired featured listing').featured,
    false
  );
  assert.equal(
    listingsAfterExpiryCleanup.body.listings.find(({ title }) => title === 'Still featured listing').featured,
    true
  );
  const verifyCleanup = new Database(databasePath);
  try {
    assert.deepEqual(
      verifyCleanup.prepare(`
        SELECT status FROM ad_campaigns
        WHERE listing_id = ? ORDER BY id
      `).all(cleanupListings.get('Still featured listing')),
      [{ status: 'expired' }, { status: 'active' }]
    );
    assert.deepEqual(
      verifyCleanup.prepare(`
        SELECT status, is_featured FROM listings
        WHERE id IN (?, ?) ORDER BY title
      `).all(
        cleanupListings.get('Expired featured listing'),
        cleanupListings.get('Still featured listing')
      ),
      [{ status: 'active', is_featured: 0 }, { status: 'active', is_featured: 1 }]
    );
  } finally {
    verifyCleanup.close();
  }

  const invalidLogin = await request(port, '/api/auth/login', {
    method: 'POST',
    body: { email: 'api-user@example.test', password: 'incorrect-password' }
  });
  assert.equal(invalidLogin.status, 401);
  assert.deepEqual(invalidLogin.body, { message: 'Invalid email or password.' });

  const login = await request(port, '/api/auth/login', {
    method: 'POST',
    body: { email: 'API-USER@example.test', password: 'secure-password' }
  });
  assert.equal(login.status, 200);
  const token = login.body.token;
  assert.equal(Object.hasOwn(login.body.user, 'password_hash'), false);

  const emptySavedListings = await request(port, '/api/saved-listings', { token });
  assert.equal(emptySavedListings.status, 200);
  assert.deepEqual(emptySavedListings.body, { listings: [] });

  const savedListing = await request(port, `/api/saved-listings/${activeListing.id}`, {
    method: 'POST',
    token
  });
  assert.equal(savedListing.status, 201);
  const retrievedSavedListings = await request(port, '/api/saved-listings', { token });
  assert.equal(retrievedSavedListings.status, 200);
  assert.deepEqual(retrievedSavedListings.body, { listings: [activeListing] });

  const secondRegistration = await request(port, '/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Second API User',
      email: 'second-api-user@example.test',
      password: 'secure-password'
    }
  });
  assert.equal(secondRegistration.status, 201);
  const secondLogin = await request(port, '/api/auth/login', {
    method: 'POST',
    body: { email: 'second-api-user@example.test', password: 'secure-password' }
  });
  assert.equal(secondLogin.status, 200);
  const secondToken = secondLogin.body.token;
  assert.equal((await request(port, '/api/admin/dashboard', { token: secondToken })).status, 403);
  assert.deepEqual((await request(port, '/api/messages', { token: secondToken })).body, {
    messages: []
  });

  const thirdRegistration = await request(port, '/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Third API User',
      email: 'third-api-user@example.test',
      password: 'secure-password'
    }
  });
  assert.equal(thirdRegistration.status, 201);
  const thirdLogin = await request(port, '/api/auth/login', {
    method: 'POST',
    body: { email: 'third-api-user@example.test', password: 'secure-password' }
  });
  assert.equal(thirdLogin.status, 200);
  const thirdToken = thirdLogin.body.token;

  const messageDatabase = new Database(databasePath);
  let ownedListingId;
  let messageId;
  try {
    const listing = messageDatabase.prepare(`
      INSERT INTO listings (title, type, location, description, status, owner_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      'Message ownership fixture',
      'sale',
      'Test location',
      'Fixture listing for message ownership tests.',
      'active',
      secondRegistration.body.user.id
    );
    ownedListingId = listing.lastInsertRowid;
    const message = messageDatabase.prepare(`
      INSERT INTO messages (listing_id, sender_id, sender_name, sender_email, message)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      ownedListingId,
      registration.body.user.id,
      registration.body.user.name,
      registration.body.user.email,
      'Ownership-filtered message fixture.'
    );
    messageId = message.lastInsertRowid;
  } finally {
    messageDatabase.close();
  }

  const senderMessages = await request(port, '/api/messages', { token });
  assert.equal(senderMessages.status, 200);
  assert.deepEqual(senderMessages.body.messages, [{
    id: messageId,
    listingId: ownedListingId,
    listingTitle: 'Message ownership fixture',
    senderId: registration.body.user.id,
    senderName: registration.body.user.name,
    senderEmail: registration.body.user.email,
    ownerId: secondRegistration.body.user.id,
    ownerName: secondRegistration.body.user.name,
    ownerEmail: secondRegistration.body.user.email,
    message: 'Ownership-filtered message fixture.',
    status: 'new',
    direction: 'sent',
    createdAt: senderMessages.body.messages[0].createdAt
  }]);

  const ownerMessages = await request(port, '/api/messages', { token: secondToken });
  assert.equal(ownerMessages.status, 200);
  assert.equal(ownerMessages.body.messages.length, 1);
  assert.equal(ownerMessages.body.messages[0].id, messageId);
  assert.equal(ownerMessages.body.messages[0].direction, 'received');

  const unrelatedUserMessages = await request(port, '/api/messages', { token: thirdToken });
  assert.equal(unrelatedUserMessages.status, 200);
  assert.deepEqual(unrelatedUserMessages.body, { messages: [] });

  const secondUserEmptySavedListings = await request(port, '/api/saved-listings', {
    token: secondToken
  });
  assert.deepEqual(secondUserEmptySavedListings.body, { listings: [] });

  const secondSavedListing = await request(port, `/api/saved-listings/${listings.body.listings[1].id}`, {
    method: 'POST',
    token: secondToken
  });
  assert.equal(secondSavedListing.status, 201);
  const secondUserSavedListings = await request(port, '/api/saved-listings', {
    token: secondToken
  });
  assert.deepEqual(secondUserSavedListings.body, { listings: [listings.body.listings[1]] });
  const firstUserSavedListingsAfterSecondSave = await request(port, '/api/saved-listings', { token });
  assert.deepEqual(firstUserSavedListingsAfterSecondSave.body, { listings: [activeListing] });

  const me = await request(port, '/api/auth/me', { token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, 'api-user@example.test');

  const forbidden = await request(port, '/api/admin/dashboard', { token });
  assert.equal(forbidden.status, 403);

  const database = new Database(databasePath);
  try {
    database.prepare('UPDATE users SET is_admin = 1, role = ? WHERE id = ?')
      .run('administrator', registration.body.user.id);
  } finally {
    database.close();
  }
  const promotedAdmin = await request(port, '/api/admin/dashboard', { token });
  assert.equal(promotedAdmin.status, 200, output);
  assert.ok(Array.isArray(promotedAdmin.body.listings));
  assert.ok(Array.isArray(promotedAdmin.body.users));
  assert.ok(Array.isArray(promotedAdmin.body.messages));
  assert.ok(Array.isArray(promotedAdmin.body.reports));
  assert.ok(Array.isArray(promotedAdmin.body.investmentOpportunities));
  assert.ok(Array.isArray(promotedAdmin.body.investmentOrders));
  assert.deepEqual(promotedAdmin.body.reports, []);
  assert.deepEqual(promotedAdmin.body.investmentOpportunities, []);
  assert.deepEqual(promotedAdmin.body.investmentOrders, []);
  const updatedMe = await request(port, '/api/auth/me', { token });
  assert.equal(updatedMe.body.user.role, 'administrator');
  assert.equal(updatedMe.body.user.isAdmin, true);

  const investmentOrdersErrorDatabase = new Database(databasePath);
  try {
    investmentOrdersErrorDatabase.prepare(`
      ALTER TABLE investment_orders RENAME TO investment_orders_failure_fixture
    `).run();
  } finally {
    investmentOrdersErrorDatabase.close();
  }
  const failedInvestmentOrders = await request(port, '/api/investment-orders', { token: thirdToken });
  assert.equal(failedInvestmentOrders.status, 500);
  assert.deepEqual(failedInvestmentOrders.body, { message: 'Internal server error.' });

  const dashboardErrorDatabase = new Database(databasePath);
  try {
    dashboardErrorDatabase.prepare('DROP TABLE reports').run();
  } finally {
    dashboardErrorDatabase.close();
  }
  const failedDashboard = await request(port, '/api/admin/dashboard', { token });
  assert.equal(failedDashboard.status, 500);
  assert.deepEqual(failedDashboard.body, { message: 'Internal server error.' });

  const expiredToken = jwt.sign(
    { sub: registration.body.user.id, authTokenVersion: 0 },
    jwtSecret,
    { expiresIn: -1 }
  );
  assert.equal((await request(port, '/api/auth/me', { token: expiredToken })).status, 401);

  const logout = await request(port, '/api/auth/logout', { method: 'POST', token });
  assert.equal(logout.status, 200);
  assert.equal((await request(port, '/api/auth/me', { token })).status, 401);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const failed = await request(port, '/api/auth/login', {
      method: 'POST',
      body: { email: 'limited@example.test', password: 'incorrect-password' }
    });
    assert.equal(failed.status, 401);
  }
  const limited = await request(port, '/api/auth/login', {
    method: 'POST',
    body: { email: 'limited@example.test', password: 'incorrect-password' }
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['retry-after'], '900');

  const savedListingsDatabase = new Database(databasePath);
  try {
    savedListingsDatabase.prepare('DROP TABLE saved_listings').run();
  } finally {
    savedListingsDatabase.close();
  }
  const failedSavedListings = await request(port, '/api/saved-listings', { token: secondToken });
  assert.equal(failedSavedListings.status, 500);
  assert.deepEqual(failedSavedListings.body, { message: 'Internal server error.' });

  const messageErrorDatabase = new Database(databasePath);
  try {
    messageErrorDatabase.prepare('DROP TABLE messages').run();
  } finally {
    messageErrorDatabase.close();
  }
  const failedMessages = await request(port, '/api/messages', { token: thirdToken });
  assert.equal(failedMessages.status, 500);
  assert.deepEqual(failedMessages.body, { message: 'Internal server error.' });

  const alertErrorDatabase = new Database(databasePath);
  try {
    alertErrorDatabase.prepare('DROP TABLE investor_alert_preferences').run();
  } finally {
    alertErrorDatabase.close();
  }
  const failedInvestorAlerts = await request(port, '/api/investor-alerts', { token: thirdToken });
  assert.equal(failedInvestorAlerts.status, 500);
  assert.deepEqual(failedInvestorAlerts.body, { message: 'Internal server error.' });

  const opportunitiesErrorDatabase = new Database(databasePath);
  try {
    opportunitiesErrorDatabase.prepare('DROP TABLE investment_opportunities').run();
  } finally {
    opportunitiesErrorDatabase.close();
  }
  const failedOpportunities = await request(port, '/api/investment-opportunities');
  assert.equal(failedOpportunities.status, 500);
  assert.deepEqual(failedOpportunities.body, { message: 'Internal server error.' });

  const cleaningRequestsErrorDatabase = new Database(databasePath);
  try {
    cleaningRequestsErrorDatabase.prepare('DROP TABLE cleaning_service_requests').run();
  } finally {
    cleaningRequestsErrorDatabase.close();
  }
  const failedCleaningRequests = await request(port, '/api/cleaning-requests', { token: thirdToken });
  assert.equal(failedCleaningRequests.status, 500);
  assert.deepEqual(failedCleaningRequests.body, { message: 'Internal server error.' });
});

test('production SQLite startup initializes async database before serving listing details', {
  timeout: 30000
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-production-sqlite-'));
  const databasePath = path.join(directory, 'production.sqlite');
  const environment = {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: '0',
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: databasePath,
    JWT_SECRET: randomBytes(32).toString('hex'),
    ADMIN_EMAIL: 'admin@production.example.test',
    ADMIN_PASSWORD: 'synthetic-production-admin-password',
    CORS_ORIGIN: 'https://propinet.example.test',
    AUTHENTICATION_ENABLED: 'true',
    MARKETPLACE_ENABLED: 'true',
    ENQUIRIES_ENABLED: 'true',
    RESEND_API_KEY: 'synthetic-resend-key',
    EMAIL_FROM: 'Propinet <noreply@propinet.example.test>',
    TWILIO_ACCOUNT_SID: 'ACsyntheticaccount',
    TWILIO_AUTH_TOKEN: 'synthetic-twilio-token',
    TWILIO_FROM_NUMBER: '+12345678901'
  };
  for (const name of [
    'DATABASE_URL',
    'LOCAL_POSTGRES_URL',
    'LOCAL_POSTGRES_DATABASE',
    'LOCAL_POSTGRES_SCHEMA',
    'LOCAL_POSTGRES_ENABLED'
  ]) {
    environment[name] = '';
  }

  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { output += chunk; });

  let port;
  for (let attempt = 0; attempt < 150 && !port; attempt += 1) {
    if (child.exitCode !== null) assert.fail(`Production server exited: ${output}`);
    const match = output.match(/API running on http:\/\/localhost:(\d+)/);
    if (match) port = Number(match[1]);
    else await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(port, `Production server did not start: ${output}`);

  const listings = await request(port, '/api/listings');
  assert.equal(listings.status, 200);
  const detail = await request(port, `/api/listings/${listings.body.listings[0].id}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.listing, listings.body.listings[0]);
  const disabledWebhook = await request(port, '/api/monetization/webhooks/paystack', {
    method: 'POST',
    body: {}
  });
  assert.equal(disabledWebhook.status, 503);
  assert.deepEqual(disabledWebhook.body, { message: 'Payments are disabled for this environment.' });
});

test('server shutdown exits after closing the async SQLite worker', {
  timeout: 15000
}, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-shutdown-'));
  const databasePath = path.join(directory, 'shutdown.sqlite');
  const environment = {
    ...process.env,
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1',
    PORT: '0',
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: databasePath,
    JWT_SECRET: randomBytes(32).toString('hex')
  };
  for (const name of [
    'DATABASE_URL',
    'LOCAL_POSTGRES_URL',
    'LOCAL_POSTGRES_DATABASE',
    'LOCAL_POSTGRES_SCHEMA',
    'LOCAL_POSTGRES_ENABLED'
  ]) {
    delete environment[name];
  }

  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([
        once(child, 'exit'),
        new Promise(resolve => {
          const timeout = setTimeout(resolve, 5000);
          timeout.unref();
        })
      ]);
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  for (let attempt = 0; attempt < 100 && child.exitCode === null; attempt += 1) {
    if (output.includes('API running on')) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.match(output, /API running on/);
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const exitResult = await Promise.race([
    exited,
    new Promise(resolve => {
      const timeout = setTimeout(() => resolve(null), 5000);
      timeout.unref();
    })
  ]);
  assert.ok(exitResult, `Server did not exit after SIGTERM: ${output}`);
  assert.deepEqual(exitResult, [0, null], output);
});
