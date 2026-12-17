const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { Client } = require('pg');
const { test } = require('node:test');
const createLocalPostgresDatabase = require('../src/postgres-local-db');
const createAsyncDatabase = require('../src/async-database');
const { cleanupPostgres } = require('./postgres-test-helpers');
const { validateLocalConnection } = createLocalPostgresDatabase;

const connectionString = process.env.TEST_POSTGRES_URL;
const database = process.env.TEST_POSTGRES_DATABASE;
const requirePostgresTests = process.env.REQUIRE_POSTGRES_TESTS || '';
if (!['', 'true', 'false'].includes(requirePostgresTests)) {
  throw new Error('REQUIRE_POSTGRES_TESTS must be set to true or false.');
}
if (requirePostgresTests === 'true' && (!connectionString || !database)) {
  throw new Error('REQUIRE_POSTGRES_TESTS=true requires TEST_POSTGRES_URL and TEST_POSTGRES_DATABASE.');
}

test('PostgreSQL cleanup closes all resources even when schema deletion fails', async () => {
  const calls = [];
  const client = { query: async query => { calls.push(query); throw new Error('synthetic drop failure'); },
    end: async () => { calls.push('end'); } };
  await assert.rejects(cleanupPostgres({ client, connected: true,
    schemas: ['propinet_test_first', 'propinet_test_second'],
    databases: [{ close: async () => calls.push('close') }] }), /cleanup failed/);
  assert.deepEqual(calls, ['close', 'DROP SCHEMA IF EXISTS "propinet_test_first" CASCADE',
    'DROP SCHEMA IF EXISTS "propinet_test_second" CASCADE', 'end']);
});

test('PostgreSQL cleanup closes remaining resources and preserves schemas when worker close fails', async () => {
  const calls = [];
  await assert.rejects(cleanupPostgres({ connected: true, schemas: ['propinet_test_first'],
    client: { query: async () => calls.push('drop'), end: async () => calls.push('end') },
    databases: [{ close: async () => { calls.push('first'); throw new Error('synthetic close failure'); } },
      { close: async () => calls.push('second') }] }), /cleanup failed/);
  assert.deepEqual(calls, ['first', 'second', 'end']);
});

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

test('explicit SQLite selection rejects local PostgreSQL test settings', () => {
  const environment = {
    NODE_ENV: 'development',
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: '/unused/synthetic.sqlite',
    LOCAL_POSTGRES_ENABLED: 'true',
    LOCAL_POSTGRES_URL: 'postgresql://test:test@127.0.0.1/propinet_test_synthetic',
    LOCAL_POSTGRES_DATABASE: 'propinet_test_synthetic',
    LOCAL_POSTGRES_SCHEMA: 'propinet_test_synthetic'
  };
  assert.throws(() => createAsyncDatabase.resolveDatabaseConfig(environment),
    /Local PostgreSQL test settings require the existing local PostgreSQL test adapter/);
});

const availablePort = async () => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
};

const jsonRequest = async (baseUrl, endpoint, { token, ...options } = {}) => {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${baseUrl}/api${endpoint}`, { ...options, headers });
  return { response, body: await response.json() };
};

test('PostgreSQL schema initialization preserves circular foreign keys on reopen', {
  skip: (!connectionString || !database)
    && 'Set TEST_POSTGRES_URL and TEST_POSTGRES_DATABASE to an isolated loopback test database.'
}, async (t) => {
  const schema = `propinet_test_${process.pid}_${randomUUID().replaceAll('-', '')}`;
  const environment = {
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1',
    LOCAL_POSTGRES_ENABLED: 'true',
    LOCAL_POSTGRES_DATABASE: database,
    LOCAL_POSTGRES_SCHEMA: schema
  };
  validateLocalConnection(connectionString, { ...process.env, ...environment });
  const adminClient = new Client({ connectionString });
  let connected = false;
  t.after(() => cleanupPostgres({ client: adminClient, connected, schemas: [schema] }));
  await adminClient.connect();
  connected = true;
  const originalEnvironment = Object.fromEntries(
    Object.keys(environment).map(name => [name, process.env[name]])
  );
  const statements = [
    'CREATE TABLE first_member (id INTEGER PRIMARY KEY, second_id INTEGER, FOREIGN KEY (second_id) REFERENCES second_member(id))',
    'CREATE TABLE second_member (id INTEGER PRIMARY KEY, first_id INTEGER, FOREIGN KEY (first_id) REFERENCES first_member(id))',
    `CREATE TABLE inline_first (
      id INTEGER PRIMARY KEY,
      second_id INTEGER CONSTRAINT inline_ref REFERENCES inline_second(id)
        ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED CHECK (second_id > 0),
      description TEXT DEFAULT 'REFERENCES inline_second(id)'
    )`,
    `CREATE TABLE inline_second (
      id INTEGER PRIMARY KEY,
      first_id INTEGER REFERENCES inline_first(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE [Quoted, child] (
      [id] INTEGER PRIMARY KEY,
      \`parent\`\`id\` INTEGER CONSTRAINT [named ref] REFERENCES /* target */ [Quoted parent]([id])
        ON /* action */ DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
      [note] TEXT DEFAULT 'datetime(1) ? window_started_at INTEGER',
      [backslash] TEXT DEFAULT '\\',
      [window_started_at] INTEGER,
      [created_at] TEXT
    )`,
    `CREATE TABLE \`Quoted parent\` (
      [id] INTEGER PRIMARY KEY,
      [child] INTEGER,
      CONSTRAINT [parent child] FOREIGN KEY ([child]) REFERENCES [Quoted, child]([id])
    )`,
    'CREATE TABLE composite_parent (a INTEGER, b INTEGER, UNIQUE (a, b))',
    'CREATE TABLE composite_child (a INTEGER, b INTEGER, FOREIGN KEY (a, b) REFERENCES composite_parent(a, b) MATCH FULL)',
    'CREATE TABLE partial_child (a INTEGER, b INTEGER, FOREIGN KEY (a, b) REFERENCES composite_parent(a, b) MATCH PARTIAL)'
  ];
  try {
    Object.assign(process.env, environment);
    const first = createLocalPostgresDatabase(connectionString, statements);
    try {
      first.exec('INSERT INTO first_member (id) VALUES (1)');
      first.exec('INSERT INTO second_member (id, first_id) VALUES (2, 1)');
      first.exec('UPDATE first_member SET second_id = 2 WHERE id = 1');
      first.exec('INSERT INTO inline_first (id) VALUES (10)');
      first.exec('INSERT INTO inline_second (id, first_id) VALUES (20, 10)');
      first.exec('UPDATE inline_first SET second_id = 20 WHERE id = 10');
      first.transaction(() => {
        first.exec('INSERT INTO "Quoted, child" ("id", "parent`id") VALUES (30, 40)');
        first.exec('INSERT INTO "Quoted parent" ("id", "child") VALUES (40, 30)');
      })();
      first.exec('INSERT INTO composite_child VALUES (1, NULL)');
      first.exec('INSERT INTO partial_child VALUES (1, NULL)');
      assert.throws(() => first.exec('INSERT INTO composite_child VALUES (1, 2)'), error => error.code === '23503');
    } finally {
      first.close();
    }
    const reopened = createLocalPostgresDatabase(connectionString, statements);
    try {
      assert.equal(reopened.prepare('SELECT second_id FROM first_member WHERE id = 1').get().second_id, 2);
      assert.equal(reopened.prepare('SELECT 42::bigint AS value').get().value, 42);
      assert.throws(
        () => reopened.prepare('SELECT 9007199254740993::bigint AS value').get(),
        /bigint exceeds the safe JavaScript integer range/
      );
      assert.throws(
        () => reopened.exec('INSERT INTO first_member (id, second_id) VALUES (3, 999)'),
        error => error.code === '23503'
      );
      assert.throws(
        () => reopened.exec('DELETE FROM second_member WHERE id = 2'),
        error => error.code === '23503'
      );
      assert.equal(reopened.prepare('SELECT second_id FROM inline_first WHERE id = 10').get().second_id, 20);
      assert.throws(
        () => reopened.exec('INSERT INTO inline_second (id, first_id) VALUES (21, 999)'),
        error => error.code === '23503'
      );
      assert.throws(
        () => reopened.exec('INSERT INTO inline_first (id, second_id) VALUES (11, 999)'),
        error => error.code === '23503'
      );
      reopened.exec('DELETE FROM inline_second WHERE id = 20');
      assert.equal(reopened.prepare('SELECT second_id FROM inline_first WHERE id = 10').get().second_id, null);
      reopened.transaction(() => {
        reopened.exec('INSERT INTO inline_first (id, second_id) VALUES (12, 22)');
        reopened.exec('INSERT INTO inline_second (id, first_id) VALUES (22, 12)');
      })();
      reopened.exec('DELETE FROM inline_first WHERE id = 12');
      assert.equal(reopened.prepare('SELECT id FROM inline_second WHERE id = 22').get(), undefined);
      assert.throws(
        () => reopened.exec('INSERT INTO "Quoted parent" ("id", "child") VALUES (41, 999)'),
        error => error.code === '23503'
      );
      reopened.exec('UPDATE "Quoted parent" SET "child" = NULL WHERE "id" = 40');
      reopened.exec('DELETE FROM "Quoted parent" WHERE "id" = 40');
      assert.equal(reopened.prepare('SELECT "parent`id" FROM "Quoted, child" WHERE "id" = 30').get()['parent`id'], null);
    } finally {
      reopened.close();
    }
    const inlineConstraint = await adminClient.query(`
      SELECT condeferrable, condeferred, confdeltype FROM pg_constraint
      WHERE conrelid = $1::regclass AND conname = 'inline_ref'
    `, [`"${schema}".inline_first`]);
    assert.deepEqual(inlineConstraint.rows[0], {
      condeferrable: true,
      condeferred: true,
      confdeltype: 'n'
    });
    const quotedDefault = await adminClient.query(`SELECT note, backslash FROM "${schema}"."Quoted, child" WHERE id = 30`);
    assert.equal(quotedDefault.rows[0].note, 'datetime(1) ? window_started_at INTEGER');
    assert.equal(quotedDefault.rows[0].backslash, '\\');
    const quotedTypes = await adminClient.query(`
      SELECT attname, format_type(atttypid, atttypmod) AS type
      FROM pg_attribute WHERE attrelid = $1::regclass
        AND attname IN ('window_started_at', 'created_at') ORDER BY attname
    `, [`"${schema}"."Quoted, child"`]);
    assert.deepEqual(quotedTypes.rows, [
      { attname: 'created_at', type: 'timestamp with time zone' },
      { attname: 'window_started_at', type: 'bigint' }
    ]);
    await adminClient.query(`
      CREATE TABLE "${schema}".collision_table (
        id INTEGER PRIMARY KEY,
        first_id INTEGER,
        CONSTRAINT collision_table_fk_1 CHECK (id > 0)
      )
    `);
    assert.throws(
      () => createLocalPostgresDatabase(connectionString, [
        'CREATE TABLE collision_table (id INTEGER PRIMARY KEY, first_id INTEGER, FOREIGN KEY (first_id) REFERENCES first_member(id))'
      ]),
      /Constraint collision_table_fk_1 on collision_table is not a foreign key/
    );
    const collision = await adminClient.query(`
      SELECT contype FROM pg_constraint
      WHERE conrelid = $1::regclass AND conname = 'collision_table_fk_1'
    `, [`"${schema}".collision_table`]);
    assert.equal(collision.rows[0].contype, 'c');
    await adminClient.query(`
      CREATE TABLE "${schema}"."Quoted collision" (
        id INTEGER PRIMARY KEY, first_id INTEGER,
        CONSTRAINT "named collision" CHECK (id > 0)
      )
    `);
    assert.throws(
      () => createLocalPostgresDatabase(connectionString, [
        'CREATE TABLE [Quoted collision] (id INTEGER PRIMARY KEY, first_id INTEGER CONSTRAINT [named collision] REFERENCES first_member(id))'
      ]),
      /Constraint named collision on "Quoted collision" is not a foreign key/
    );
    assert.throws(
      () => createLocalPostgresDatabase(connectionString, [
        'CREATE TABLE [Quoted collision] (id INTEGER PRIMARY KEY, first_id INTEGER, CONSTRAINT /* comment */ [named collision] FOREIGN KEY (first_id) REFERENCES first_member(id))'
      ]),
      /Constraint named collision on "Quoted collision" is not a foreign key/
    );
    await adminClient.query(`
      CREATE TABLE "${schema}".foreign_collision (
        id INTEGER PRIMARY KEY, member_id INTEGER,
        CONSTRAINT foreign_collision_fk_1 FOREIGN KEY (member_id) REFERENCES "${schema}".second_member(id)
      )
    `);
    assert.throws(
      () => createLocalPostgresDatabase(connectionString, [
        'CREATE TABLE foreign_collision (id INTEGER PRIMARY KEY, member_id INTEGER, FOREIGN KEY (member_id) REFERENCES first_member(id))'
      ]),
      /Foreign key constraint foreign_collision_fk_1 on foreign_collision differs from the requested schema/
    );
    await adminClient.query(`INSERT INTO "${schema}".foreign_collision VALUES (1, 2)`);
    await assert.rejects(
      adminClient.query(`INSERT INTO "${schema}".foreign_collision VALUES (2, 1)`),
      error => error.code === '23503'
    );
    const timed = createLocalPostgresDatabase(connectionString, statements);
    const originalWait = Atomics.wait;
    try {
      assert.throws(() => timed.transaction(() => {
        Atomics.wait = () => 'timed-out';
        timed.prepare('SELECT 1').get();
      })(), /query timed out; the connection was closed/);
      assert.throws(() => timed.prepare('SELECT 1').get(), /connection is closed/);
    } finally {
      Atomics.wait = originalWait;
      timed.close();
    }
  } finally {
    for (const [name, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('local PostgreSQL backend preserves the API behavior exercised on SQLite', {
  skip: (!connectionString || !database)
    && 'Set TEST_POSTGRES_URL and TEST_POSTGRES_DATABASE to an isolated loopback test database.'
}, async (t) => {
  const schema = `propinet_test_${process.pid}_${randomUUID().replaceAll('-', '')}`;
  assert.doesNotThrow(
    () => validateLocalConnection(connectionString, {
      ...process.env,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      LOCAL_POSTGRES_ENABLED: 'true',
      LOCAL_POSTGRES_DATABASE: database,
      LOCAL_POSTGRES_SCHEMA: schema
    }),
    'TEST_POSTGRES_URL must point to the explicitly configured isolated loopback test database.'
  );

  const adminClient = new Client({ connectionString });
  let connected = false;
  let serverProcess;
  t.after(() => cleanupPostgres({ client: adminClient, connected, schemas: [schema], stop: async () => {
    if (serverProcess && serverProcess.exitCode === null && serverProcess.signalCode === null) {
      const exited = once(serverProcess, 'exit');
      serverProcess.kill('SIGTERM');
      const timer = setTimeout(() => serverProcess.kill('SIGKILL'), 3000);
      try { await exited; } finally { clearTimeout(timer); }
    }
  } }));
  await adminClient.connect();
  connected = true;

  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverEnvironment = {
      ...process.env,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_PATH: path.join(os.tmpdir(), `propinet-unused-${process.pid}.sqlite`),
      LOCAL_POSTGRES_ENABLED: 'true',
      LOCAL_POSTGRES_URL: connectionString,
      LOCAL_POSTGRES_DATABASE: database,
      LOCAL_POSTGRES_SCHEMA: schema,
      ADMIN_EMAIL: 'admin@propinet.global',
      ADMIN_PASSWORD: 'Admin@1234',
      CORS_ORIGIN: 'https://propinet.test',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      TWILIO_ACCOUNT_SID: '',
      TWILIO_AUTH_TOKEN: '',
      TWILIO_FROM_NUMBER: ''
  };
  delete serverEnvironment.DATABASE_BACKEND;
  delete serverEnvironment.DATABASE_URL;
  delete serverEnvironment.REQUIRED_SQLITE_MOUNT_PATH;
  delete serverEnvironment.STAGING_BACKUP_ENABLED;
  const startServer = () => spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: serverEnvironment,
    stdio: ['ignore', 'ignore', 'pipe']
  });
  serverProcess = startServer();
  let serverErrors = '';
  serverProcess.stderr.setEncoding('utf8');
  serverProcess.stderr.on('data', chunk => { serverErrors += chunk; });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (serverProcess.exitCode !== null) break;
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      ready = response.ok;
      if (ready) break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, `API server did not start: ${serverErrors}`);

  const listings = await jsonRequest(baseUrl, '/listings');
  assert.equal(listings.response.status, 200);
  assert.ok(listings.body.listings.some(listing => listing.sample));

  const owners = await adminClient.query(`
    INSERT INTO "${schema}".users (name, email, password_hash, role)
    VALUES ('Featured owner', $1, 'test', 'buyer'),
           ('Premium owner', $2, 'test', 'buyer'),
           ('Regular owner', $3, 'test', 'buyer')
    RETURNING id
  `, [`featured-${randomUUID()}@propinet.test`, `premium-${randomUUID()}@propinet.test`,
    `regular-${randomUUID()}@propinet.test`]);
  const [featuredOwner, premiumOwner, regularOwner] = owners.rows.map(row => row.id);
  const transaction = await adminClient.query(`
    INSERT INTO "${schema}".billing_transactions
      (reference, user_id, type, amount, description, status)
    VALUES ($1, $2, 'subscription', 1, 'Ordering test', 'paid')
    RETURNING id
  `, [`ordering-${randomUUID()}`, premiumOwner]);
  const transactionId = transaction.rows[0].id;
  await adminClient.query(`
    INSERT INTO "${schema}".subscriptions
      (user_id, plan_key, billing_period, status, starts_at, ends_at, transaction_id)
    VALUES ($1, 'property_owner', 'monthly', 'active', CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP + INTERVAL '1 day', $2)
  `, [premiumOwner, transactionId]);
  const orderingFixtures = await adminClient.query(`
    INSERT INTO "${schema}".listings
      (title, type, location, description, status, owner_id, is_featured, created_at)
    VALUES ('Featured', 'sale', 'Lagos', 'Ordering test', 'active', $1, 1, '2020-01-01'),
           ('Premium old', 'sale', 'Lagos', 'Ordering test', 'active', $2, 0, '2021-01-01'),
           ('Premium new', 'sale', 'Lagos', 'Ordering test', 'active', $2, 0, '2022-01-01'),
           ('Regular old', 'sale', 'Lagos', 'Ordering test', 'active', $3, 0, '2023-01-01'),
           ('Regular new', 'sale', 'Lagos', 'Ordering test', 'active', $3, 0, '2024-01-01')
    RETURNING id, title
  `, [featuredOwner, premiumOwner, regularOwner]);
  const fixtureIds = orderingFixtures.rows.map(row => row.id);
  await adminClient.query(`
    INSERT INTO "${schema}".ad_campaigns
      (user_id, listing_id, advertisement_type, status, starts_at, ends_at, transaction_id)
    VALUES ($1, $2, 'property', 'active', CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP + INTERVAL '1 day', $3)
  `, [premiumOwner, fixtureIds[0], transactionId]);
  const orderedListings = await jsonRequest(baseUrl, '/listings');
  assert.equal(orderedListings.response.status, 200);
  assert.deepEqual(
    orderedListings.body.listings.filter(listing => fixtureIds.includes(listing.id)).map(listing => listing.title),
    ['Featured', 'Premium new', 'Premium old', 'Regular new', 'Regular old']
  );
  await adminClient.query(`DELETE FROM "${schema}".ad_campaigns WHERE listing_id = ANY($1::integer[])`, [fixtureIds]);
  await adminClient.query(`DELETE FROM "${schema}".listings WHERE id = ANY($1::integer[])`, [fixtureIds]);

  const credentials = {
    name: 'PostgreSQL Parity User',
    email: `postgres-${randomUUID()}@propinet.test`,
    password: 'ParityPassword123'
  };
  const registration = await jsonRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: JSON.stringify(credentials)
  });
  assert.equal(registration.response.status, 201);

  const login = await jsonRequest(baseUrl, '/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: credentials.email, password: credentials.password })
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.body.user.email, credentials.email);

  const submission = await jsonRequest(baseUrl, '/listings', {
    method: 'POST',
    token: registration.body.token,
    body: JSON.stringify({
      title: 'PostgreSQL parity listing',
      type: 'sale',
      propertyType: 'Apartment',
      location: 'Lagos',
      countryCode: 'NG',
      price: 25000000,
      description: 'Local PostgreSQL integration test listing.'
    })
  });
  assert.equal(submission.response.status, 201);

  const adminLogin = await jsonRequest(baseUrl, '/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@propinet.global', password: 'Admin@1234' })
  });
  assert.equal(adminLogin.response.status, 200);
  const adminToken = adminLogin.body.token;

  const verified = await jsonRequest(baseUrl, `/admin/listings/${submission.body.listing.id}/verify`, {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({})
  });
  assert.equal(verified.response.status, 200);

  const rentLeaseListings = [];
  for (const type of ['rent', 'lease']) {
    const listing = await jsonRequest(baseUrl, '/listings', {
      method: 'POST',
      token: registration.body.token,
      body: JSON.stringify({
        title: `PostgreSQL ${type} listing`,
        type,
        propertyType: 'Apartment',
        location: 'London',
        countryCode: 'GB',
        price: 2500,
        description: `Local PostgreSQL ${type} parity listing.`
      })
    });
    assert.equal(listing.response.status, 201);
    assert.equal(listing.body.listing.currency, 'GBP');
    rentLeaseListings.push(listing.body.listing);
    const approved = await jsonRequest(baseUrl, `/admin/listings/${listing.body.listing.id}/verify`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({})
    });
    assert.equal(approved.response.status, 200);
  }

  const buyerRegistration = await jsonRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'PostgreSQL Parity Buyer',
      email: `buyer-${randomUUID()}@propinet.test`,
      password: 'ParityPassword123',
      role: 'buyer'
    })
  });
  assert.equal(buyerRegistration.response.status, 201);
  const saved = await jsonRequest(baseUrl, `/saved-listings/${submission.body.listing.id}`, {
    method: 'POST',
    token: buyerRegistration.body.token
  });
  assert.equal(saved.response.status, 201);
  assert.equal(saved.body.saved, true);
  const enquiry = await jsonRequest(baseUrl, '/messages', {
    method: 'POST',
    token: buyerRegistration.body.token,
    body: JSON.stringify({
      listingId: submission.body.listing.id,
      message: 'I would like to discuss purchasing this property.'
    })
  });
  assert.equal(enquiry.response.status, 201);
  const responded = await jsonRequest(baseUrl, `/messages/${enquiry.body.id}`, {
    method: 'PATCH',
    token: registration.body.token,
    body: JSON.stringify({ status: 'responded' })
  });
  assert.equal(responded.response.status, 200);
  assert.ok(rentLeaseListings.every(listing => ['rent', 'lease'].includes(listing.type)));

  const professionalListings = [];
  for (const professional of [
    { role: 'builder', type: 'development' },
    { role: 'mechanic', type: 'mechanic' },
    { role: 'cleaner', type: 'cleaning' }
  ]) {
    const provider = await jsonRequest(baseUrl, '/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: `PostgreSQL ${professional.role}`,
        email: `${professional.role}-${randomUUID()}@propinet.test`,
        password: 'ParityPassword123',
        role: professional.role
      })
    });
    assert.equal(provider.response.status, 201);
    const listing = await jsonRequest(baseUrl, '/listings', {
      method: 'POST',
      token: provider.body.token,
      body: JSON.stringify({
        title: `PostgreSQL ${professional.role} service`,
        type: professional.type,
        propertyType: 'Professional service',
        location: 'Lagos',
        price: 0,
        description: `Local PostgreSQL ${professional.role} parity listing.`
      })
    });
    assert.equal(listing.response.status, 201);
    const approved = await jsonRequest(baseUrl, `/admin/listings/${listing.body.listing.id}/verify`, {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({})
    });
    assert.equal(approved.response.status, 200);
    professionalListings.push({ ...listing.body.listing, providerToken: provider.body.token });
  }

  const cleaningRequest = await jsonRequest(baseUrl, '/cleaning-requests', {
    method: 'POST',
    token: buyerRegistration.body.token,
    body: JSON.stringify({
      listingId: professionalListings[2].id,
      location: 'Lagos',
      details: 'Post-renovation cleaning'
    })
  });
  assert.equal(cleaningRequest.response.status, 201);
  const acknowledged = await jsonRequest(
    baseUrl,
    `/cleaning-requests/${cleaningRequest.body.request.id}`,
    {
      method: 'PATCH',
      token: professionalListings[2].providerToken,
      body: JSON.stringify({ status: 'acknowledged' })
    }
  );
  assert.equal(acknowledged.response.status, 200);

  const group = await jsonRequest(baseUrl, '/investor-groups', {
    method: 'POST',
    token: registration.body.token,
    body: JSON.stringify({
      name: 'PostgreSQL parity group',
      description: 'Local database compatibility test group.',
      focus: 'Property investment',
      location: 'Lagos'
    })
  });
  assert.equal(group.response.status, 201);
  const joined = await jsonRequest(baseUrl, `/investor-groups/${group.body.group.id}/join`, {
    method: 'POST',
    token: buyerRegistration.body.token
  });
  assert.equal(joined.response.status, 201);
  const groupPost = await jsonRequest(baseUrl, `/investor-groups/${group.body.group.id}/posts`, {
    method: 'POST',
    token: registration.body.token,
    body: JSON.stringify({ body: 'PostgreSQL group discussion.' })
  });
  assert.equal(groupPost.response.status, 201);
  const groupProposal = await jsonRequest(baseUrl, `/investor-groups/${group.body.group.id}/proposals`, {
    method: 'POST',
    token: registration.body.token,
    body: JSON.stringify({
      title: 'Review a local opportunity',
      description: 'Proposal created by the PostgreSQL parity test.',
      amount: 1000000
    })
  });
  assert.equal(groupProposal.response.status, 201);
  const groupVote = await jsonRequest(
    baseUrl,
    `/investor-group-proposals/${groupProposal.body.proposal.id}/vote`,
    {
      method: 'POST',
      token: buyerRegistration.body.token,
      body: JSON.stringify({ vote: 'support' })
    }
  );
  assert.equal(groupVote.response.status, 200);
  const closedProposal = await jsonRequest(
    baseUrl,
    `/investor-group-proposals/${groupProposal.body.proposal.id}/close`,
    { method: 'POST', token: registration.body.token }
  );
  assert.equal(closedProposal.response.status, 200);
  assert.equal(closedProposal.body.status, 'approved');

  const opportunity = await jsonRequest(baseUrl, '/investment-opportunities', {
    method: 'POST',
    token: registration.body.token,
    body: JSON.stringify({
      title: 'PostgreSQL parity opportunity',
      description: 'Local database compatibility test opportunity.',
      location: 'Lagos',
      investmentType: 'equity',
      minimumInvestment: 1000000,
      targetAmount: 5000000,
      expectedReturn: 'Not guaranteed',
      riskDisclosure: 'Capital may be lost; returns are not guaranteed.'
    })
  });
  assert.equal(opportunity.response.status, 201);
  const publishedOpportunity = await jsonRequest(
    baseUrl,
    `/admin/investment-opportunities/${opportunity.body.opportunity.id}/verify`,
    { method: 'POST', token: adminToken }
  );
  assert.equal(publishedOpportunity.response.status, 200);
  const investmentOrder = await jsonRequest(
    baseUrl,
    `/investment-opportunities/${opportunity.body.opportunity.id}/orders`,
    {
      method: 'POST',
      token: buyerRegistration.body.token,
      body: JSON.stringify({ amount: 1000000 })
    }
  );
  assert.equal(investmentOrder.response.status, 201);
  assert.equal(investmentOrder.body.order.status, 'submitted');

  const catalog = await jsonRequest(baseUrl, '/monetization/catalog');
  assert.equal(catalog.response.status, 200);
  assert.ok(catalog.body.plans.some(plan => plan.key === 'builder'));
  assert.ok(catalog.body.plans.some(plan => plan.key === 'mechanic'));

  const report = await jsonRequest(baseUrl, '/reports', {
    method: 'POST',
    token: registration.body.token,
    body: JSON.stringify({
      listingId: submission.body.listing.id,
      listingTitle: 'PostgreSQL parity listing',
      reason: 'Parity test report'
    })
  });
  assert.equal(report.response.status, 201);

  const dashboard = await jsonRequest(baseUrl, '/admin/dashboard', {
    token: adminToken
  });
  assert.equal(dashboard.response.status, 200);
  assert.ok(dashboard.body.reports.some(item => item.id === report.body.id));
  assert.equal(dashboard.body.stats.pendingInvestmentOrders, 1);

  const foreignKeyCount = await adminClient.query(`
    SELECT count(*)::integer AS total FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = $1 AND c.contype = 'f'
  `, [schema]);
  assert.ok(foreignKeyCount.rows[0].total > 0);
  const exited = once(serverProcess, 'exit');
  serverProcess.kill('SIGTERM');
  await exited;
  serverProcess = startServer();
  serverProcess.stderr.setEncoding('utf8');
  serverProcess.stderr.on('data', chunk => { serverErrors += chunk; });
  ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (serverProcess.exitCode !== null || serverProcess.signalCode !== null) break;
    try {
      ready = (await fetch(`${baseUrl}/api/health`)).ok;
      if (ready) break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, `API server did not restart: ${serverErrors}`);
  const reopenedForeignKeyCount = await adminClient.query(`
    SELECT count(*)::integer AS total FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = $1 AND c.contype = 'f'
  `, [schema]);
  assert.equal(reopenedForeignKeyCount.rows[0].total, foreignKeyCount.rows[0].total);
  await assert.rejects(
    adminClient.query(`INSERT INTO "${schema}".investor_group_members (group_id, user_id) VALUES (-1, -1)`),
    error => error.code === '23503'
  );
  const reopenedListings = await jsonRequest(baseUrl, '/listings');
  assert.equal(reopenedListings.response.status, 200);
  assert.ok(reopenedListings.body.listings.some(listing => listing.id === submission.body.listing.id));
});
