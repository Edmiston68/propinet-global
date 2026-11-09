const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const migrateSqliteSchema = require('../src/sqlite-migrations');

const createLegacyDatabase = () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'buyer',
      is_admin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE cleaning_service_requests (
      id INTEGER PRIMARY KEY,
      details TEXT NOT NULL
    );
    CREATE TABLE listings (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      currency TEXT NOT NULL,
      owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE TABLE reports (
      id INTEGER PRIMARY KEY,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY,
      sender_name TEXT NOT NULL
    );
    INSERT INTO users
      (id, name, email, password_hash, role, is_admin, created_at, updated_at)
    VALUES (1, 'Existing Admin', 'admin@propinet.test', 'unchanged-hash',
      'administrator', 1, '2025-01-01', '2025-01-02');
    INSERT INTO cleaning_service_requests (id, details) VALUES (10, 'Existing request');
    INSERT INTO listings (id, title, currency, owner_id) VALUES
      (20, 'Ownerless listing', 'NGN', NULL),
      (21, 'Owned listing', 'USD', 1);
    INSERT INTO reports (id, reason, created_at) VALUES (30, 'Existing report', '2025-02-03');
    INSERT INTO messages (id, sender_name) VALUES (40, 'Existing sender');
  `);
  return db;
};

const columnNames = (db, table) => db.pragma(`table_info(${table})`)
  .map(column => column.name);

test('SQLite migration upgrades reviewed legacy schema and preserves existing records', () => {
  const db = createLegacyDatabase();
  try {
    db.exec(`
      ALTER TABLE listings ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
      UPDATE listings SET is_sample = 1 WHERE id = 20;
    `);
    migrateSqliteSchema(db);
    migrateSqliteSchema(db);

    assert.deepEqual(
      db.prepare(`
        SELECT name, email, password_hash, role, is_admin, auth_token_version
        FROM users WHERE id = 1
      `).get(),
      {
        name: 'Existing Admin',
        email: 'admin@propinet.test',
        password_hash: 'unchanged-hash',
        role: 'administrator',
        is_admin: 1,
        auth_token_version: 0
      }
    );
    assert.deepEqual(
      db.prepare(`
        SELECT id, title, currency, country_code, owner_id, is_sample, is_external
        FROM listings ORDER BY id
      `).all(),
      [
        {
          id: 20,
          title: 'Ownerless listing',
          currency: 'NGN',
          country_code: 'NG',
          owner_id: null,
          is_sample: 1,
          is_external: 0
        },
        {
          id: 21,
          title: 'Owned listing',
          currency: 'USD',
          country_code: null,
          owner_id: 1,
          is_sample: 0,
          is_external: 0
        }
      ]
    );
    assert.equal(
      db.prepare('SELECT updated_at FROM reports WHERE id = 30').get().updated_at,
      '2025-02-03'
    );
    assert.equal(
      db.prepare('SELECT details FROM cleaning_service_requests WHERE id = 10').get().details,
      'Existing request'
    );
    assert.equal(
      db.prepare('SELECT sender_name, status FROM messages WHERE id = 40').get().status,
      'new'
    );
    for (const [table, column] of [
      ['users', 'auth_token_version'],
      ['cleaning_service_requests', 'completed_at'],
      ['listings', 'country_code'],
      ['listings', 'is_sample'],
      ['listings', 'source_name'],
      ['listings', 'source_url'],
      ['listings', 'is_external'],
      ['reports', 'updated_at'],
      ['messages', 'sender_id'],
      ['messages', 'status']
    ]) {
      assert.ok(columnNames(db, table).includes(column), `${table}.${column} should exist`);
    }
  } finally {
    db.close();
  }
});

test('SQLite migration rolls back partial schema changes and succeeds on retry', () => {
  const db = createLegacyDatabase();
  try {
    db.exec(`
      ALTER TABLE listings ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
      UPDATE listings SET is_sample = 1 WHERE id = 20;
      ALTER TABLE listings ADD COLUMN country_code TEXT;
      ALTER TABLE reports ADD COLUMN updated_at TEXT;
      CREATE TRIGGER fail_report_backfill
      BEFORE UPDATE OF updated_at ON reports
      BEGIN
        SELECT RAISE(ABORT, 'forced migration failure');
      END;
    `);

    assert.throws(() => migrateSqliteSchema(db), /forced migration failure/);
    assert.equal(columnNames(db, 'users').includes('auth_token_version'), false);
    assert.equal(columnNames(db, 'cleaning_service_requests').includes('completed_at'), false);
    assert.equal(columnNames(db, 'listings').includes('source_name'), false);
    assert.equal(db.prepare('SELECT country_code FROM listings WHERE id = 20').get().country_code, null);
    assert.equal(db.prepare('SELECT updated_at FROM reports WHERE id = 30').get().updated_at, null);
    assert.equal(columnNames(db, 'messages').includes('status'), false);
    assert.equal(
      db.prepare('SELECT password_hash, role, is_admin FROM users WHERE id = 1').get().password_hash,
      'unchanged-hash'
    );

    db.exec('DROP TRIGGER fail_report_backfill');
    migrateSqliteSchema(db);
    assert.equal(
      db.prepare('SELECT country_code, is_sample FROM listings WHERE id = 20').get().country_code,
      'NG'
    );
    assert.deepEqual(
      db.prepare('SELECT is_sample FROM listings WHERE id = 20').get(),
      { is_sample: 1 }
    );
    assert.equal(columnNames(db, 'users').includes('auth_token_version'), true);
  } finally {
    db.close();
  }
});

test('SQLite migration stops on unclassified legacy listings until reviewed', () => {
  const db = createLegacyDatabase();
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.throws(() => migrateSqliteSchema(db), /operator review.*no is_sample column/);
      assert.equal(columnNames(db, 'users').includes('auth_token_version'), false);
      assert.equal(columnNames(db, 'listings').includes('is_sample'), false);
      assert.equal(columnNames(db, 'listings').includes('country_code'), false);
      assert.deepEqual(
        db.prepare('SELECT id, title, owner_id FROM listings ORDER BY id').all(),
        [
          { id: 20, title: 'Ownerless listing', owner_id: null },
          { id: 21, title: 'Owned listing', owner_id: 1 }
        ]
      );
    }

    db.exec(`
      ALTER TABLE listings ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
      UPDATE listings SET is_sample = 1 WHERE id = 20;
    `);
    migrateSqliteSchema(db);
    migrateSqliteSchema(db);
    assert.deepEqual(db.prepare('SELECT id, is_sample FROM listings ORDER BY id').all(), [
      { id: 20, is_sample: 1 },
      { id: 21, is_sample: 0 }
    ]);
  } finally {
    db.close();
  }
});

test('empty legacy listings table upgrades safely without operator review', () => {
  const db = createLegacyDatabase();
  try {
    db.exec('DELETE FROM listings');
    migrateSqliteSchema(db);
    migrateSqliteSchema(db);
    assert.ok(columnNames(db, 'listings').includes('is_sample'));
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM listings').get().count, 0);
  } finally {
    db.close();
  }
});

test('owner deletion and repeated migrations preserve genuine, sample, and external classifications', () => {
  const db = createLegacyDatabase();
  try {
    db.exec(`
      ALTER TABLE listings ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE listings ADD COLUMN is_external INTEGER NOT NULL DEFAULT 0;
      UPDATE listings SET is_sample = 1 WHERE id = 20;
      INSERT INTO listings (id, title, currency, owner_id, is_sample, is_external)
      VALUES (22, 'External listing', 'NGN', NULL, 0, 1),
             (23, 'Other genuine listing', 'NGN', NULL, 0, 0);
    `);
    migrateSqliteSchema(db);
    db.exec('DELETE FROM users WHERE id = 1');
    migrateSqliteSchema(db);
    migrateSqliteSchema(db);
    assert.deepEqual(db.prepare(`
      SELECT id, owner_id, is_sample, is_external FROM listings ORDER BY id
    `).all(), [
      { id: 20, owner_id: null, is_sample: 1, is_external: 0 },
      { id: 21, owner_id: null, is_sample: 0, is_external: 0 },
      { id: 22, owner_id: null, is_sample: 0, is_external: 1 },
      { id: 23, owner_id: null, is_sample: 0, is_external: 0 }
    ]);
  } finally {
    db.close();
  }
});

test('SQLite migration retries safe backfills when columns already exist', () => {
  const db = createLegacyDatabase();
  try {
    db.exec(`
      ALTER TABLE listings ADD COLUMN country_code TEXT;
      ALTER TABLE listings ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE listings ADD COLUMN source_name TEXT;
      ALTER TABLE listings ADD COLUMN source_url TEXT;
      ALTER TABLE listings ADD COLUMN is_external INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE reports ADD COLUMN updated_at TEXT;
      UPDATE listings SET is_external = 1 WHERE id = 20;
    `);

    migrateSqliteSchema(db);

    assert.deepEqual(
      db.prepare('SELECT country_code, is_sample, is_external FROM listings WHERE id = 20').get(),
      { country_code: 'NG', is_sample: 0, is_external: 1 }
    );
    assert.equal(
      db.prepare('SELECT updated_at FROM reports WHERE id = 30').get().updated_at,
      '2025-02-03'
    );
  } finally {
    db.close();
  }
});

const startupEnvironment = (databasePath) => ({
  PATH: process.env.PATH,
  NODE_ENV: 'development',
  PROPINET_LOCAL_DEVELOPMENT: 'true',
  HOST: '127.0.0.1',
  DATABASE_PATH: databasePath
});

test('fresh in-memory application startup initializes sample listings', () => {
  const result = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const db = require('./src/db');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM listings').get().count, 5);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM listings WHERE is_sample = 1').get().count, 5);
    db.close();
  `], { cwd: path.resolve(__dirname, '..'), env: startupEnvironment(':memory:'), encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test('application startup rolls back schema initialization when legacy listings need review', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-migration-review-'));
  const databasePath = path.join(directory, 'fixture.sqlite');
  try {
    const legacy = createLegacyDatabase();
    try {
      await legacy.backup(databasePath);
    } finally {
      legacy.close();
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = spawnSync(process.execPath, ['-e', "require('./src/db')"], {
        cwd: path.resolve(__dirname, '..'),
        env: startupEnvironment(databasePath),
        encoding: 'utf8'
      });
      assert.ifError(result.error);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /operator review.*no is_sample column/);
      const db = new Database(databasePath, { readonly: true });
      try {
        assert.equal(columnNames(db, 'listings').includes('is_sample'), false);
        assert.equal(columnNames(db, 'users').includes('auth_token_version'), false);
        assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'auth_rate_limits'").get(), undefined);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM listings').get().count, 2);
      } finally {
        db.close();
      }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
