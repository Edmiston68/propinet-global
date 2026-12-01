const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { BackupError, createBackup } = require('../scripts/backup-sqlite');
const { RestoreError, restoreBackup } = require('../scripts/restore-sqlite');

const scriptPath = path.join(__dirname, '..', 'scripts', 'backup-sqlite.js');
const restoreScriptPath = path.join(__dirname, '..', 'scripts', 'restore-sqlite.js');

const makeFixture = t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-backup-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const sourcePath = path.join(directory, 'source.db');
  const database = new Database(sourcePath);
  database.pragma('journal_mode = WAL');
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE owners (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE items (id INTEGER PRIMARY KEY, owner_id INTEGER REFERENCES owners(id), label TEXT);
    INSERT INTO owners (name) VALUES ('dummy-one'), ('dummy-two');
    INSERT INTO items (owner_id, label) VALUES (1, 'dummy-a'), (2, 'dummy-b');
  `);
  return { directory, sourcePath, database, destDir: path.join(directory, 'backups') };
};

const sha256 = filePath => crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
const countRows = (filePath, table) => {
  const database = new Database(filePath, { readonly: true });
  try {
    return database.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total;
  } finally {
    database.close();
  }
};

test('generated backups, sidecars and partial copies are ignored in default and custom destinations', () => {
  const repository = path.join(__dirname, '..');
  const files = [
    'data/propinet.db.backup-audit-final',
    'data/propinet.db.backup-audit-final-wal',
    'data/propinet.db.backup-audit-final-shm',
    'data/backups/propinet.db.backup-20260101-1-abcdef.sqlite',
    ...['data/backups', 'custom/backup'].flatMap(directory => [
      `${directory}/propinet.db.backup-20260101T123456789Z-42-abcdef.sqlite`,
      ...['-wal', '-shm', '-journal'].map(suffix => `${directory}/propinet.db.backup-20260101T123456789Z-42-abcdef.sqlite${suffix}`),
      ...['', '-wal', '-shm', '-journal'].flatMap(suffix => [
        `${directory}/.propinet-sqlite-backup-20260101T123456789Z-42-abcdef.partial${suffix}`,
        `${directory}/.propinet.db.20260101T123456789Z-42-abcdef.partial${suffix}`
      ])
    ])
  ];
  for (const file of files) {
    const result = spawnSync('git', ['check-ignore', '-q', '--', file], { cwd: repository });
    assert.equal(result.status, 0, `${file} should be ignored`);
  }
  for (const file of ['custom/backup/.notes.partial', 'data/backups/.important.partial', 'custom/backup/notes.js']) {
    const result = spawnSync('git', ['check-ignore', '-q', '--', file], { cwd: repository });
    assert.equal(result.status, 1, `${file} should not be ignored`);
  }
});

test('backup of a live WAL database is consistent, verified and self-contained', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  // The newest rows stay in the -wal file because the writer connection is still open.
  database.exec("INSERT INTO owners (name) VALUES ('dummy-wal')");
  assert.ok(fs.existsSync(`${sourcePath}-wal`));
  const result = await createBackup({ source: sourcePath, destDir });
  t.after(() => database.close());

  assert.equal(path.dirname(result.path), fs.realpathSync(destDir));
  assert.equal(countRows(result.path, 'owners'), 3);
  assert.equal(fs.existsSync(`${result.path}-wal`), false);
  assert.equal(fs.existsSync(`${result.path}-shm`), false);
  assert.equal(fs.statSync(result.path).mode & 0o077, 0);
  assert.deepEqual(fs.readdirSync(destDir), [path.basename(result.path)]);
});

test('backups never overwrite each other and stay independent of later source changes', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const first = await createBackup({ source: sourcePath, destDir });
  const firstHash = sha256(first.path);
  database.exec("INSERT INTO owners (name) VALUES ('dummy-later'); DELETE FROM items;");
  const second = await createBackup({ source: sourcePath, destDir });

  assert.notEqual(first.path, second.path);
  assert.equal(sha256(first.path), firstHash);
  assert.equal(countRows(first.path, 'owners'), 2);
  assert.equal(countRows(first.path, 'items'), 2);
  assert.equal(countRows(second.path, 'owners'), 3);
  assert.equal(countRows(second.path, 'items'), 0);
});

test('invalid, missing and corrupt sources are rejected without leaving backups or touching the source', async t => {
  const { directory, destDir } = makeFixture(t);
  const textPath = path.join(directory, 'not-a-database.db');
  fs.writeFileSync(textPath, 'this is not a database');
  const textHash = sha256(textPath);
  await assert.rejects(createBackup({ source: textPath, destDir }), BackupError);
  assert.equal(sha256(textPath), textHash);

  await assert.rejects(createBackup({ source: path.join(directory, 'missing.db'), destDir }), BackupError);
  await assert.rejects(createBackup({ source: directory, destDir }), BackupError);

  // Valid header followed by garbage pages must fail verification or the copy itself.
  const corruptPath = path.join(directory, 'corrupt.db');
  const header = Buffer.from('SQLite format 3\0', 'latin1');
  fs.writeFileSync(corruptPath, Buffer.concat([header, crypto.randomBytes(8192)]));
  const corruptHash = sha256(corruptPath);
  await assert.rejects(createBackup({ source: corruptPath, destDir }), BackupError);
  assert.equal(sha256(corruptPath), corruptHash);

  const leftovers = fs.existsSync(destDir) ? fs.readdirSync(destDir) : [];
  assert.deepEqual(leftovers, []);
});

test('a backup that fails foreign key verification is rejected and removed', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  database.pragma('foreign_keys = OFF');
  database.exec("INSERT INTO items (owner_id, label) VALUES (999, 'dummy-orphan')");
  t.after(() => database.close());
  const before = countRows(sourcePath, 'items');

  await assert.rejects(createBackup({ source: sourcePath, destDir }), /foreign_key_check/);
  assert.deepEqual(fs.readdirSync(destDir), []);
  assert.equal(countRows(sourcePath, 'items'), before);
});

test('command line interface creates a verified backup and reports no data', t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const env = { PATH: process.env.PATH, DATABASE_PATH: sourcePath, BACKUP_DIR: destDir };
  const output = execFileSync(process.execPath, [scriptPath], { env, encoding: 'utf8' });

  assert.match(output, /integrity_check: ok, foreign_key_check: ok/);
  assert.doesNotMatch(output, /dummy-/);
  assert.equal(fs.readdirSync(destDir).length, 1);

  const failure = spawnSync(process.execPath, [scriptPath, '--source', path.join(destDir, 'missing.db')], {
    env, encoding: 'utf8'
  });
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /does not exist/);
  assert.equal(fs.readdirSync(destDir).length, 1);
});

test('command line backup uses the default destination or an explicit destination override', t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const customDir = path.join(directory, 'custom');
  execFileSync(process.execPath, [scriptPath, '--source', sourcePath], {
    env: { PATH: process.env.PATH }, encoding: 'utf8'
  });
  assert.equal(fs.readdirSync(destDir).length, 1);
  execFileSync(process.execPath, [scriptPath, '--source', sourcePath, '--dest-dir', customDir], {
    env: { PATH: process.env.PATH, BACKUP_DIR: destDir }, encoding: 'utf8'
  });
  assert.equal(fs.readdirSync(destDir).length, 1);
  assert.equal(fs.readdirSync(customDir).length, 1);
});

test('verified backup restores to a new protected database without replacing the target', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const backup = await createBackup({ source: sourcePath, destDir });
  const targetPath = path.join(directory, 'restored.db');

  const result = await restoreBackup({ backup: backup.path, target: targetPath });

  assert.equal(result.path, targetPath);
  assert.equal(result.checksum, sha256(targetPath));
  assert.equal(countRows(targetPath, 'owners'), 2);
  assert.equal(countRows(targetPath, 'items'), 2);
  assert.equal(fs.statSync(targetPath).mode & 0o077, 0);
  await assert.rejects(
    restoreBackup({ backup: backup.path, target: targetPath }),
    /target database already exists/
  );
  assert.equal(countRows(targetPath, 'owners'), 2);
  assert.equal(fs.readdirSync(directory).some(name => name.includes('restore-')), false);
});

test('restore rejects invalid backups and leaves an existing database untouched', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const backup = await createBackup({ source: sourcePath, destDir });
  const targetPath = path.join(directory, 'existing.db');
  fs.writeFileSync(targetPath, 'preserve-this-target', { mode: 0o600 });
  const targetHash = sha256(targetPath);

  await assert.rejects(
    restoreBackup({ backup: backup.path, target: targetPath }),
    RestoreError
  );
  assert.equal(sha256(targetPath), targetHash);

  const corruptPath = path.join(directory, 'corrupt.sqlite');
  fs.writeFileSync(corruptPath, 'not a sqlite database');
  const freshTarget = path.join(directory, 'fresh.db');
  await assert.rejects(
    restoreBackup({ backup: corruptPath, target: freshTarget }),
    /not a valid SQLite/
  );
  assert.equal(fs.existsSync(freshTarget), false);
});

test('command line restore publishes only to an absent target', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const backup = await createBackup({ source: sourcePath, destDir });
  const targetPath = path.join(directory, 'cli-restored.db');
  const env = { PATH: process.env.PATH, DATABASE_PATH: targetPath };
  const output = execFileSync(process.execPath, [
    restoreScriptPath,
    '--backup',
    backup.path
  ], { env, encoding: 'utf8' });

  assert.match(output, /without replacing an existing target/);
  assert.match(output, /SHA-256: [a-f0-9]{64}/);
  assert.equal(countRows(targetPath, 'items'), 2);
  const second = spawnSync(process.execPath, [
    restoreScriptPath,
    '--backup',
    backup.path,
    '--target',
    targetPath
  ], { env, encoding: 'utf8' });
  assert.equal(second.status, 1);
  assert.match(second.stderr, /already exists/);
});
