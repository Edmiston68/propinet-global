const assert = require('node:assert/strict');
const { execFileSync, spawnSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { BackupError, createBackup } = require('../scripts/backup-sqlite');
const { RestoreError, restoreBackup } = require('../scripts/restore-sqlite');
const { exportBackup } = require('../scripts/export-sqlite');
const { pruneBackups } = require('../scripts/prune-sqlite-backups');
const { checkBackup } = require('../scripts/check-sqlite-backup');
const { runBackup } = require('../scripts/run-sqlite-backup');
const { restoreEncrypted } = require('../scripts/restore-encrypted-sqlite');
const { rehearse } = require('../scripts/rehearse-encrypted-sqlite');
const { transferEncrypted } = require('../scripts/transfer-encrypted-backup');
const { runCycle, startScheduler } = require('../scripts/schedule-sqlite-backup');
const { recordStatus, checkStatus } = require('../scripts/sqlite-backup-status');
const { checkRecoveryHealth } = require('../scripts/check-recovery-health');
const maintenance = require('../scripts/sqlite-maintenance');
const acquireSqliteInstanceLock = require('../src/sqlite-instance-lock');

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
    'data/propinet.db.maintenance-incomplete',
    'data/backups/propinet.db.backup-20260101-1-abcdef.sqlite',
    ...['data/backups', 'custom/backup'].flatMap(directory => [
      `${directory}/propinet.db.backup-20260101T123456789Z-42-abcdef.sqlite`,
      ...['-wal', '-shm', '-journal'].map(suffix => `${directory}/propinet.db.backup-20260101T123456789Z-42-abcdef.sqlite${suffix}`),
      ...['', '-wal', '-shm', '-journal'].flatMap(suffix => [
        `${directory}/.propinet-sqlite-backup-20260101T123456789Z-42-abcdef.partial${suffix}`,
        `${directory}/.propinet-sqlite-restore-123-42-abcdef.partial${suffix}`,
        `${directory}/.propinet-sqlite-decrypt-abcdef.partial${suffix}`,
        `${directory}/.propinet.db.20260101T123456789Z-42-abcdef.partial${suffix}`
      ]),
      `${directory}/.propinet-encrypted-export-abcdef.partial`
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
  assert.equal(result.checksum, sha256(result.path));
  assert.deepEqual(fs.readdirSync(destDir), [path.basename(result.path)]);
});

test('backup holds the maintenance gate until snapshot completion and releases it on failure', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const originalBackup = Database.prototype.backup;
  Database.prototype.backup = function (...args) {
    assert.throws(() => maintenance.enter(sourcePath), /EEXIST/);
    assert.throws(() => acquireSqliteInstanceLock(sourcePath), /maintenance or startup lock/);
    return originalBackup.apply(this, args);
  };
  try {
    await createBackup({ source: sourcePath, destDir });
  } finally {
    Database.prototype.backup = originalBackup;
  }
  assert.equal(fs.existsSync(`${sourcePath}.maintenance-lock`), false);
  database.pragma('foreign_keys = OFF');
  database.exec("INSERT INTO items (owner_id, label) VALUES (999, 'orphan')");
  await assert.rejects(createBackup({ source: sourcePath, destDir }), /foreign_key_check/);
  assert.equal(fs.existsSync(`${sourcePath}.maintenance-lock`), false);
});

test('backup refuses maintenance and hard-linked database aliases', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  database.close();
  maintenance.enter(sourcePath);
  await assert.rejects(createBackup({ source: sourcePath, destDir }), /maintenance or startup lock/);
  await maintenance.leave(sourcePath);
  const alias = path.join(directory, 'alias.db');
  fs.linkSync(sourcePath, alias);
  await assert.rejects(createBackup({ source: alias, destDir }), /without hard links/);
});

test('maintenance rejects a second application using a hard-link alias created after entry', async t => {
  const { directory, database, sourcePath } = makeFixture(t);
  database.close();
  maintenance.enter(sourcePath);
  const alias = path.join(directory, 'late-alias.db');
  fs.linkSync(sourcePath, alias);
  const script = `require(${JSON.stringify(path.join(__dirname, '..', 'src', 'sqlite-instance-lock.js'))})(process.argv[1])`;
  const child = spawnSync(process.execPath, ['-e', script, alias], { encoding: 'utf8' });
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /hard links/);
  assert.equal(fs.existsSync(`${alias}.instance-lock`), false);
  fs.unlinkSync(alias);
  await maintenance.leave(sourcePath);
});

test('terminated backup leaves a gate that blocks maintenance and startup', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  database.close();
  const script = `
    const Database = require(${JSON.stringify(require.resolve('better-sqlite3'))});
    Database.prototype.backup = () => { process.stdout.write('snapshot-started\\n'); return new Promise(() => {}); };
    require(${JSON.stringify(path.join(__dirname, '..', 'scripts', 'backup-sqlite.js'))})
      .createBackup({ source: process.argv[1], destDir: process.argv[2] });
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ['-e', script, sourcePath, destDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Backup did not begin.')), 5000);
    child.stdout.once('data', () => { clearTimeout(timer); resolve(); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', () => { clearTimeout(timer); reject(new Error('Backup exited before starting.')); });
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  child.kill('SIGKILL');
  await closed;
  assert.throws(() => maintenance.enter(sourcePath), /EEXIST/);
  assert.throws(() => acquireSqliteInstanceLock(sourcePath), /maintenance or startup lock/);
  fs.unlinkSync(`${sourcePath}.maintenance-lock`);
  maintenance.enter(sourcePath);
  await maintenance.leave(sourcePath);
});

test('optional backup write pause blocks other SQLite writers and releases after the snapshot', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const originalBackup = Database.prototype.backup;
  let blocked = false;
  Database.prototype.backup = function (...args) {
    const writer = new Database(sourcePath, { timeout: 0 });
    try {
      assert.throws(() => writer.exec("INSERT INTO owners (name) VALUES ('during-pause')"), /database is locked/);
      blocked = true;
    } finally {
      writer.close();
    }
    return originalBackup.apply(this, args);
  };
  let backup;
  try {
    backup = await createBackup({ source: sourcePath, destDir, pauseWrites: true });
  } finally {
    Database.prototype.backup = originalBackup;
  }
  assert.equal(blocked, true);
  database.exec("INSERT INTO owners (name) VALUES ('after-pause')");
  assert.equal(countRows(backup.path, 'owners'), 2);
  assert.equal(countRows(sourcePath, 'owners'), 3);
});

test('backup with write pause fails rather than bypassing an existing writer', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  database.exec('BEGIN IMMEDIATE');
  try {
    await assert.rejects(createBackup({ source: sourcePath, destDir, pauseWrites: true }), /SQLITE_BUSY/);
  } finally {
    database.exec('ROLLBACK');
  }
  assert.deepEqual(fs.readdirSync(destDir), []);
});

test('write pause is released after backup verification fails', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  database.pragma('foreign_keys = OFF');
  database.exec("INSERT INTO items (owner_id, label) VALUES (999, 'orphan')");
  await assert.rejects(createBackup({ source: sourcePath, destDir, pauseWrites: true }), /foreign_key_check/);
  database.exec("INSERT INTO owners (name) VALUES ('write-after-failure')");
  assert.equal(countRows(sourcePath, 'owners'), 3);
  assert.deepEqual(fs.readdirSync(destDir), []);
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
  assert.match(output, /SHA-256: [a-f0-9]{64}/);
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

test('restore blocks application startup while publishing an absent target', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const backup = await createBackup({ source: sourcePath, destDir });
  const target = path.join(directory, 'restored.db');
  const originalCopy = fs.copyFileSync;
  fs.copyFileSync = function (...args) {
    assert.throws(() => acquireSqliteInstanceLock(target), /maintenance or startup lock/);
    return originalCopy.apply(this, args);
  };
  try {
    await restoreBackup({ backup: backup.path, target, checksum: backup.checksum });
  } finally {
    fs.copyFileSync = originalCopy;
  }
  assert.equal(fs.existsSync(`${target}.maintenance-lock`), false);
  assert.equal(sha256(target), backup.checksum);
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

test('restore rejects unexpected checksums and existing database sidecars', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const backup = await createBackup({ source: sourcePath, destDir });
  const target = path.join(directory, 'restored.db');
  await assert.rejects(restoreBackup({ backup: backup.path, target, checksum: '0'.repeat(64) }), /does not match/);
  assert.equal(fs.existsSync(target), false);
  for (const suffix of ['-wal', '-shm', '-journal', '.instance-lock']) {
    fs.writeFileSync(`${target}${suffix}`, 'preserve');
    await assert.rejects(restoreBackup({ backup: backup.path, target, checksum: backup.checksum }), /sidecar or instance lock/);
    assert.equal(fs.readFileSync(`${target}${suffix}`, 'utf8'), 'preserve');
    fs.unlinkSync(`${target}${suffix}`);
  }
  fs.writeFileSync(`${backup.path}-wal`, 'preserve');
  await assert.rejects(restoreBackup({ backup: backup.path, target }), /backup has SQLite sidecars/);
  fs.unlinkSync(`${backup.path}-wal`);
  const restored = await restoreBackup({ backup: backup.path, target, checksum: backup.checksum });
  assert.equal(restored.checksum, backup.checksum);
});

test('encrypted export handles success, encryption failure and existing destination', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const backup = await createBackup({ source: sourcePath, destDir });
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  const age = path.join(bin, 'age');
  fs.writeFileSync(age, "#!/bin/sh\nprintf 'age-encryption.org/v1\\nencrypted-test-output'\n", { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath || ''}`;
  t.after(() => { process.env.PATH = previousPath; });
  const output = path.join(directory, 'backup.age');
  const recipient = 'age1testpublicrecipient';
  const result = await exportBackup({ backup: backup.path, destination: output, recipient });
  assert.equal(result.sourceChecksum, backup.checksum);
  assert.equal(result.checksum, sha256(output));
  assert.equal(fs.statSync(output).mode & 0o077, 0);
  await assert.rejects(exportBackup({ backup: backup.path, destination: output, recipient }), /already exists/);
  assert.equal(fs.readFileSync(output, 'utf8'), 'age-encryption.org/v1\nencrypted-test-output');
  fs.writeFileSync(age, '#!/bin/sh\nprintf plaintext\n', { mode: 0o700 });
  const invalid = path.join(directory, 'invalid.age');
  await assert.rejects(exportBackup({ backup: backup.path, destination: invalid, recipient }), /not an age encrypted backup/);
  assert.equal(fs.existsSync(invalid), false);
  fs.writeFileSync(age, '#!/bin/sh\nprintf partial\nexit 1\n', { mode: 0o700 });
  const failed = path.join(directory, 'failed.age');
  await assert.rejects(exportBackup({ backup: backup.path, destination: failed, recipient }), /Encryption failed/);
  assert.equal(fs.existsSync(failed), false);
  assert.equal(fs.readdirSync(directory).some(name => name.startsWith('.propinet-encrypted-export-')), false);
  assert.equal(sha256(backup.path), backup.checksum);
});

test('hung encryption and decryption fail without publishing output', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const backup = await createBackup({ source: sourcePath, destDir });
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'age'), '#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n', { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath || ''}`;
  t.after(() => { process.env.PATH = previousPath; });
  const output = path.join(directory, 'encrypted.age');
  await assert.rejects(exportBackup({ backup: backup.path, destination: output, recipient: 'age1test', timeoutMs: 100 }), /SIGKILL/);
  assert.equal(fs.existsSync(output), false);
  fs.writeFileSync(output, 'synthetic ciphertext');
  const target = path.join(directory, 'restored.db');
  const keys = path.join(directory, 'keys');
  fs.mkdirSync(keys);
  const identity = path.join(keys, 'identity');
  fs.writeFileSync(identity, 'synthetic identity', { mode: 0o600 });
  await assert.rejects(restoreEncrypted({
    encrypted: output, identity, target,
    encryptedChecksum: sha256(output), backupChecksum: backup.checksum, timeoutMs: 100
  }), /SIGKILL/);
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.readdirSync(directory).some(name => name.startsWith('.propinet-sqlite-decrypt-')), false);
});

const ageAvailable = spawnSync('age', ['--version'], { stdio: 'ignore' }).status === 0
  && !spawnSync('age-keygen', ['--help'], { stdio: 'ignore' }).error;
if (process.env.REQUIRE_AGE_TESTS === 'true' && !ageAvailable) {
  throw new Error('REQUIRE_AGE_TESTS=true requires age and age-keygen.');
}
test('age export decrypts back to the verified SQLite backup', { skip: !ageAvailable }, async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const backup = await createBackup({ source: sourcePath, destDir });
  const identity = path.join(directory, 'test-identity.txt');
  execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore' });
  const recipient = execFileSync('age-keygen', ['-y', identity], { encoding: 'utf8' }).trim();
  const encrypted = path.join(directory, 'backup.age');
  const exported = await exportBackup({ backup: backup.path, destination: encrypted, recipient });
  const decrypted = path.join(directory, 'decrypted.sqlite');
  execFileSync('age', ['-d', '-i', identity, '-o', decrypted, encrypted], { stdio: 'ignore' });
  assert.equal(sha256(decrypted), backup.checksum);
  assert.equal(exported.checksum, sha256(encrypted));
  assert.equal(countRows(decrypted, 'owners'), 2);
});

test('retention is opt-in and protects unrelated files and retained backups', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  for (let i = 0; i < 3; i += 1) await createBackup({ source: sourcePath, destDir });
  const unrelated = path.join(destDir, 'important.sqlite');
  fs.writeFileSync(unrelated, 'keep');
  const options = { directory: destDir, sourceName: path.basename(sourcePath), keep: 2 };
  const plan = pruneBackups(options);
  assert.equal(plan.candidates.length, 1);
  assert.equal(fs.existsSync(path.join(destDir, plan.candidates[0])), true);
  assert.throws(() => pruneBackups({ ...options, keep: 1 }), /at least 2/);
  pruneBackups({ ...options, apply: true });
  assert.equal(fs.existsSync(path.join(destDir, plan.candidates[0])), false);
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
  assert.equal(fs.readdirSync(destDir).length, 3);
  assert.equal(fs.existsSync(sourcePath), true);
});

test('retention refuses to prune if a retained backup is invalid or has sidecars', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  for (let i = 0; i < 3; i += 1) await createBackup({ source: sourcePath, destDir });
  const options = { directory: destDir, sourceName: path.basename(sourcePath), keep: 2 };
  const plan = pruneBackups(options);
  const retained = path.join(destDir, plan.retained[0]);
  fs.writeFileSync(`${retained}-wal`, 'preserve');
  assert.throws(() => pruneBackups({ ...options, apply: true }), /sidecars/);
  assert.equal(fs.existsSync(path.join(destDir, plan.candidates[0])), true);
  fs.unlinkSync(`${retained}-wal`);
  const candidate = path.join(destDir, plan.candidates[0]);
  fs.writeFileSync(`${candidate}-wal`, 'preserve');
  assert.throws(() => pruneBackups({ ...options, apply: true }), /sidecars/);
  assert.equal(fs.existsSync(candidate), true);
  fs.unlinkSync(`${candidate}-wal`);
  fs.writeFileSync(retained, 'corrupt');
  assert.throws(() => pruneBackups({ ...options, apply: true }));
  assert.equal(fs.existsSync(path.join(destDir, plan.candidates[0])), true);
});

test('retention fails closed while a backup job holds the directory lock', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  for (let i = 0; i < 3; i += 1) await createBackup({ source: sourcePath, destDir });
  const options = { directory: destDir, sourceName: path.basename(sourcePath), keep: 2 };
  const plan = pruneBackups(options);
  const lock = path.join(destDir, '.propinet-backup-job.lock');
  fs.writeFileSync(lock, 'running job');
  assert.throws(() => pruneBackups({ ...options, apply: true }), /lock exists/);
  assert.equal(fs.existsSync(path.join(destDir, plan.candidates[0])), true);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'running job');
  fs.unlinkSync(lock);
  pruneBackups({ ...options, apply: true });
  assert.equal(fs.existsSync(lock), false);
  assert.equal(fs.existsSync(path.join(destDir, plan.candidates[0])), false);
});

test('backup monitoring reports stale and corrupt backups', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const backup = await createBackup({ source: sourcePath, destDir });
  assert.equal((await checkBackup({ file: backup.path, maxAgeHours: 1 })).checksum, backup.checksum);
  const old = new Date(Date.now() - 7200000);
  fs.utimesSync(backup.path, old, old);
  await assert.rejects(checkBackup({ file: backup.path, maxAgeHours: 1 }), /stale/);
  const future = new Date(Date.now() + 60000);
  fs.utimesSync(backup.path, future, future);
  await assert.rejects(checkBackup({ file: backup.path, maxAgeHours: 1 }), /future/);
  fs.writeFileSync(backup.path, 'corrupt');
  await assert.rejects(checkBackup({ file: backup.path, maxAgeHours: 1 }));
});

test('empty files are rejected for monitoring, export and retention', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  for (let i = 0; i < 3; i += 1) await createBackup({ source: sourcePath, destDir });
  const options = { directory: destDir, sourceName: path.basename(sourcePath), keep: 2 };
  const plan = pruneBackups(options);
  const empty = path.join(destDir, plan.retained[0]);
  fs.writeFileSync(empty, '');
  await assert.rejects(checkBackup({ file: empty, maxAgeHours: 1 }), /not a valid SQLite/);
  await assert.rejects(exportBackup({ backup: empty, destination: `${empty}.age`, recipient: 'age1test' }), /not a valid SQLite/);
  assert.throws(() => pruneBackups({ ...options, apply: true }), /not a valid SQLite/);
  assert.equal(fs.existsSync(path.join(destDir, plan.candidates[0])), true);
});

test('scheduled backup job exports a verified snapshot and prevents overlapping jobs', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'age'), "#!/bin/sh\nprintf 'age-encryption.org/v1\\nencrypted-test-output'\n", { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath || ''}`;
  t.after(() => { process.env.PATH = previousPath; });
  const options = { source: sourcePath, destDir, exportDir, recipient: 'age1test' };
  const lock = path.join(destDir, '.propinet-backup-job.lock');
  fs.writeFileSync(lock, 'existing');
  await assert.rejects(runBackup(options), /lock exists/);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'existing');
  fs.unlinkSync(lock);
  const result = await runBackup(options);
  assert.equal(result.backup.checksum, sha256(result.backup.path));
  assert.equal(result.encrypted.checksum, sha256(result.encrypted.path));
  assert.equal(result.encrypted.sourceChecksum, result.backup.checksum);
  assert.equal(fs.existsSync(lock), false);
  fs.writeFileSync(path.join(bin, 'age'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  await assert.rejects(runBackup(options), /Encryption failed/);
  assert.equal(fs.existsSync(lock), false);
  assert.equal(fs.readdirSync(destDir).filter(name => name.endsWith('.sqlite')).length, 2);
  assert.equal(fs.readdirSync(exportDir).length, 1);
});

test('scheduled backup job reports missing configuration with a failing exit', t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const result = spawnSync(process.execPath, [
    path.join(__dirname, '..', 'scripts', 'run-sqlite-backup.js'),
    '--source', sourcePath, '--dest-dir', destDir
  ], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stderr).event, 'sqlite_backup_failed');
  assert.equal(fs.readdirSync(directory).includes('.propinet-backup-job.lock'), false);
});

test('backup reports cleanup failure even if a snapshot was published', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const originalUnlink = fs.unlinkSync;
  fs.unlinkSync = function (file, ...args) {
    if (path.basename(file).startsWith('.propinet-sqlite-backup-')) {
      const error = new Error('injected cleanup failure');
      error.code = 'EACCES';
      throw error;
    }
    return originalUnlink.call(this, file, ...args);
  };
  try {
    await assert.rejects(createBackup({ source: sourcePath, destDir }), /Could not remove backup partial files/);
  } finally {
    fs.unlinkSync = originalUnlink;
  }
  assert.equal(fs.readdirSync(destDir).filter(name => name.endsWith('.sqlite')).length, 1);
});

test('backup job reports disk-full failure without publishing a snapshot', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  const originalOpen = fs.openSync;
  fs.openSync = function (file, ...args) {
    if (path.basename(file).startsWith('.propinet-sqlite-backup-')) {
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    }
    return originalOpen.call(this, file, ...args);
  };
  try {
    await assert.rejects(runBackup({ source: sourcePath, destDir, exportDir, recipient: 'age1test' }), /ENOSPC/);
  } finally {
    fs.openSync = originalOpen;
  }
  assert.deepEqual(fs.readdirSync(destDir), []);
  assert.deepEqual(fs.readdirSync(exportDir), []);
});

test('scheduled encrypted backup can be decrypted and restored with its recorded checksum', { skip: !ageAvailable }, async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  const identity = path.join(directory, 'identity.txt');
  execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore' });
  const recipient = execFileSync('age-keygen', ['-y', identity], { encoding: 'utf8' }).trim();
  const result = await runBackup({ source: sourcePath, destDir, exportDir, recipient });
  const options = {
    encrypted: result.encrypted.path, identity, target: path.join(directory, 'restored.db'),
    encryptedChecksum: result.encrypted.checksum, backupChecksum: result.backup.checksum
  };
  await assert.rejects(restoreEncrypted({ ...options, encryptedChecksum: '0'.repeat(64) }), /does not match/);
  await assert.rejects(restoreEncrypted({ ...options, backupChecksum: '0'.repeat(64) }), /does not match/);
  await assert.rejects(restoreEncrypted({ ...options, identity: path.join(directory, 'missing') }), /ENOENT/);
  fs.chmodSync(identity, 0o644);
  await assert.rejects(restoreEncrypted(options), /private, owned regular file/);
  fs.chmodSync(identity, 0o600);
  const colocated = path.join(exportDir, 'identity');
  fs.copyFileSync(identity, colocated);
  await assert.rejects(restoreEncrypted({ ...options, identity: colocated }), /must not be stored/);
  fs.unlinkSync(colocated);
  assert.equal(fs.existsSync(options.target), false);
  const restored = await restoreEncrypted(options);
  assert.equal(countRows(restored.path, 'items'), 2);
  assert.equal(fs.statSync(restored.path).mode & 0o077, 0);
  await assert.rejects(restoreEncrypted(options), /target database already exists/);
  const rehearsal = {
    ...options, target: path.join(directory, 'rehearsal.db'), snapshotStartedAt: result.snapshotStartedAt,
    maxSnapshotAgeSeconds: 60, maxRestoreSeconds: 30
  };
  const verified = await rehearse(rehearsal);
  assert.equal(verified.checksum, result.backup.checksum);
  assert.ok(verified.snapshotAgeSeconds >= 0);
  await assert.rejects(rehearse({ ...rehearsal, target: path.join(directory, 'stale.db'), snapshotStartedAt: Date.now() - 61000 }), /Snapshot age/);
  const slowTarget = path.join(directory, 'slow.db');
  await assert.rejects(rehearse({ ...rehearsal, target: slowTarget, maxRestoreSeconds: 0.000000001 }), /limit exceeded/);
  assert.equal(countRows(slowTarget, 'items'), 2);
  assert.equal(fs.readdirSync(directory).some(name => name.startsWith('.propinet-sqlite-decrypt-')), false);
});

test('encrypted transfer requires verified remote readback and preserves local files on failure', { skip: !ageAvailable }, async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  const remote = path.join(directory, 'mock-remote');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  fs.mkdirSync(remote);
  const identity = path.join(directory, 'identity.txt');
  execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore' });
  const recipient = execFileSync('age-keygen', ['-y', identity], { encoding: 'utf8' }).trim();
  const adapter = path.join(directory, 'adapter');
  fs.writeFileSync(adapter, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const [action, a, b] = process.argv.slice(2);
const remote = process.env.TEST_REMOTE_DIR;
if (process.env.TEST_REMOTE_FAIL === '1') process.exit(1);
if (action === 'upload') fs.copyFileSync(a, path.join(remote, b), fs.constants.COPYFILE_EXCL);
else if (action === 'download') {
  fs.copyFileSync(path.join(remote, a), b, fs.constants.COPYFILE_EXCL);
  if (process.env.TEST_REMOTE_CORRUPT === '1') fs.appendFileSync(b, 'corruption');
} else process.exit(1);
`, { mode: 0o700 });
  const oldDir = process.env.TEST_REMOTE_DIR;
  const oldCorrupt = process.env.TEST_REMOTE_CORRUPT;
  const oldFail = process.env.TEST_REMOTE_FAIL;
  process.env.TEST_REMOTE_DIR = remote;
  t.after(() => {
    if (oldDir === undefined) delete process.env.TEST_REMOTE_DIR; else process.env.TEST_REMOTE_DIR = oldDir;
    if (oldCorrupt === undefined) delete process.env.TEST_REMOTE_CORRUPT; else process.env.TEST_REMOTE_CORRUPT = oldCorrupt;
    if (oldFail === undefined) delete process.env.TEST_REMOTE_FAIL; else process.env.TEST_REMOTE_FAIL = oldFail;
  });
  const result = await runBackup({ source: sourcePath, destDir, exportDir, recipient, transferCommand: adapter });
  assert.equal(sha256(path.join(remote, result.transfer.key)), result.encrypted.checksum);
  const rehearsal = {
    downloadCommand: adapter, objectKey: result.transfer.key, identity,
    target: path.join(directory, 'remote-restored.db'), encryptedChecksum: result.encrypted.checksum,
    backupChecksum: result.backup.checksum, snapshotStartedAt: result.snapshotStartedAt,
    maxSnapshotAgeSeconds: 60, maxRestoreSeconds: 30, verifyReadiness: true
  };
  const recovered = await rehearse(rehearsal);
  assert.equal(recovered.retrieved, true);
  assert.equal(recovered.readinessVerified, true);
  assert.equal(sha256(recovered.path), result.backup.checksum);
  assert.equal(countRows(recovered.path, 'owners'), 2);
  const activeChecksum = await sha256(sourcePath);
  await assert.rejects(rehearse({ ...rehearsal, target: sourcePath }), /target database already exists|sidecar or instance lock/);
  assert.equal(await sha256(sourcePath), activeChecksum);
  await assert.rejects(rehearse({ ...rehearsal, objectKey: '../escape', target: path.join(directory, 'bad-key.db') }), /valid object key/);
  await assert.rejects(rehearse({ ...rehearsal, identity: path.join(directory, 'missing-key'), target: path.join(directory, 'missing-key.db') }), /ENOENT/);
  const wrongIdentity = path.join(directory, 'wrong-identity.txt');
  execFileSync('age-keygen', ['-o', wrongIdentity], { stdio: 'ignore' });
  await assert.rejects(rehearse({ ...rehearsal, identity: wrongIdentity, target: path.join(directory, 'wrong-key.db') }), /Decryption failed/);
  process.env.TEST_REMOTE_CORRUPT = '1';
  await assert.rejects(rehearse({ ...rehearsal, target: path.join(directory, 'corrupt.db') }), /does not match/);
  await assert.rejects(transferEncrypted({
    file: result.encrypted.path, command: adapter, expectedChecksum: result.encrypted.checksum
  }), /checksum does not match/);
  delete process.env.TEST_REMOTE_CORRUPT;
  process.env.TEST_REMOTE_FAIL = '1';
  await assert.rejects(rehearse({ ...rehearsal, target: path.join(directory, 'failed-download.db') }), /adapter failed/);
  await assert.rejects(runBackup({ source: sourcePath, destDir, exportDir, recipient, transferCommand: adapter }), /adapter failed/);
  for (const name of ['bad-key.db', 'missing-key.db', 'wrong-key.db', 'corrupt.db', 'failed-download.db']) {
    assert.equal(fs.existsSync(path.join(directory, name)), false);
  }
  assert.equal(sha256(result.encrypted.path), result.encrypted.checksum);
  assert.equal(fs.readdirSync(destDir).filter(name => name.endsWith('.sqlite')).length, 2);
});

test('rehearsal fails when an integrity-valid restored schema cannot start the application', { skip: !ageAvailable }, async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  database.exec('CREATE TABLE users (id INTEGER PRIMARY KEY)');
  const exportDir = path.join(directory, 'exports');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  const identity = path.join(directory, 'identity.txt');
  execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore' });
  const recipient = execFileSync('age-keygen', ['-y', identity], { encoding: 'utf8' }).trim();
  const backup = await runBackup({ source: sourcePath, destDir, exportDir, recipient });
  const target = path.join(directory, 'restored.db');
  await assert.rejects(rehearse({
    encrypted: backup.encrypted.path, identity, target,
    encryptedChecksum: backup.encrypted.checksum, backupChecksum: backup.backup.checksum,
    snapshotStartedAt: backup.snapshotStartedAt, maxSnapshotAgeSeconds: 60,
    maxRestoreSeconds: 30, verifyReadiness: true
  }), /exited before readiness/);
  assert.equal(sha256(target), backup.backup.checksum);
});

test('scheduler reports backup failure and alerts, including alert delivery failure', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  const marker = path.join(directory, 'alert');
  const command = path.join(directory, 'alert-adapter');
  fs.writeFileSync(command, `#!/bin/sh\nprintf '%s' "$1" > '${marker}'\n`, { mode: 0o700 });
  const options = { source: `${sourcePath}.missing`, destDir, exportDir, recipient: 'age1test' };
  const originalError = console.error;
  const reports = [];
  console.error = value => reports.push(JSON.parse(value));
  try {
    assert.equal(await runCycle(options, command), false);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'sqlite_backup_failed');
    assert.equal(reports[0].event, 'sqlite_backup_failed');
    fs.writeFileSync(command, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    assert.equal(await runCycle(options, command), false);
    assert.equal(reports.at(-1).event, 'sqlite_backup_alert_failed');
  } finally {
    console.error = originalError;
  }
});

test('scheduler retries a busy snapshot once after reporting the failure', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'age'), "#!/bin/sh\nprintf 'age-encryption.org/v1\\nencrypted-test-output'\n", { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath || ''}`;
  t.after(() => { process.env.PATH = previousPath; });
  database.exec('BEGIN IMMEDIATE');
  const timer = setTimeout(() => database.exec('ROLLBACK'), 1200);
  const originalError = console.error;
  const originalLog = console.log;
  const events = [];
  console.error = value => events.push(JSON.parse(value).event);
  console.log = value => events.push(JSON.parse(value).event);
  try {
    assert.equal(await runCycle({ source: sourcePath, destDir, exportDir, recipient: 'age1test', pauseWrites: true }), true);
    assert.deepEqual(events, ['sqlite_backup_failed', 'sqlite_backup_retrying', 'sqlite_backup_local_complete']);
    assert.equal(fs.readdirSync(destDir).filter(name => name.endsWith('.sqlite')).length, 1);
  } finally {
    clearTimeout(timer);
    if (database.inTransaction) database.exec('ROLLBACK');
    console.error = originalError;
    console.log = originalLog;
  }
});

test('scheduler retries a transient transfer once, alerts and retains both local backups', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'age'), "#!/bin/sh\nprintf 'age-encryption.org/v1\\nencrypted-test-output'\n", { mode: 0o700 });
  const transfer = path.join(directory, 'transfer');
  const marker = path.join(directory, 'attempted');
  const remote = path.join(directory, 'remote');
  const alert = path.join(directory, 'alert');
  const alertLog = path.join(directory, 'alert-log');
  fs.writeFileSync(transfer, `#!/bin/sh\nif [ "$1" = upload ]; then\n  if [ ! -e '${marker}' ]; then touch '${marker}'; exit 75; fi\n  cp "$2" '${remote}'\nelse\n  cp '${remote}' "$3"\nfi\n`, { mode: 0o700 });
  fs.writeFileSync(alert, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${alertLog}'\n`, { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath || ''}`;
  const originalError = console.error;
  const originalLog = console.log;
  const events = [];
  console.error = value => events.push(JSON.parse(value));
  console.log = value => events.push(JSON.parse(value));
  try {
    assert.equal(await runCycle({ source: sourcePath, destDir, exportDir, recipient: 'age1test', transferCommand: transfer }, alert), true);
    assert.deepEqual(events.map(event => event.event), ['sqlite_backup_failed', 'sqlite_backup_retrying', 'sqlite_backup_transfer_verified']);
    assert.equal(events[1].reason, 'TRANSIENT_TRANSFER');
    assert.equal(fs.readFileSync(alertLog, 'utf8').trim(), 'sqlite_backup_failed');
    assert.equal(fs.readdirSync(destDir).filter(name => name.endsWith('.sqlite')).length, 2);
    assert.equal(fs.readdirSync(exportDir).filter(name => name.endsWith('.age')).length, 2);
  } finally {
    process.env.PATH = previousPath;
    console.error = originalError;
    console.log = originalLog;
  }
});

test('scheduler excludes duplicates and releases its lock after graceful shutdown', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'age'), "#!/bin/sh\nprintf 'age-encryption.org/v1\\nencrypted-test-output'\n", { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${oldPath || ''}`;
  const statusFile = path.join(directory, 'status');
  const config = { options: { source: sourcePath, destDir, exportDir, recipient: 'age1test' }, intervalSeconds: 60, statusFile };
  const scheduler = startScheduler(config);
  t.after(async () => { await scheduler.stop(); process.env.PATH = oldPath; });
  assert.throws(() => startScheduler(config), /EEXIST/);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try { if (checkStatus({ file: statusFile, maxAgeSeconds: 60 })) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(checkStatus({ file: statusFile, maxAgeSeconds: 60 }).event, 'sqlite_backup_local_complete');
  assert.equal(await scheduler.stop(), true);
  assert.equal(fs.existsSync(`${sourcePath}.backup-scheduler-lock`), false);
  const restarted = startScheduler(config);
  assert.equal(await restarted.stop(), true);
});

test('abrupt scheduler termination leaves a lock that prevents unsafe restart', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'age'), "#!/bin/sh\nprintf 'age-encryption.org/v1\\nencrypted-test-output'\n", { mode: 0o700 });
  const statusFile = path.join(directory, 'status');
  const options = { source: sourcePath, destDir, exportDir, recipient: 'age1test' };
  const child = spawn(process.execPath, [
    path.join(__dirname, '..', 'scripts', 'schedule-sqlite-backup.js'),
    '--source', sourcePath, '--dest-dir', destDir, '--export-dir', exportDir,
    '--recipient', options.recipient, '--interval-seconds', '60', '--status-file', statusFile
  ], { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH || ''}` }, stdio: 'ignore' });
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  try {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try {
        if (checkStatus({ file: statusFile, maxAgeSeconds: 60 })) break;
      } catch (error) {
        if (error.code !== 'ENOENT' && !/incomplete/.test(error.message)) throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(checkStatus({ file: statusFile, maxAgeSeconds: 60 }).event, 'sqlite_backup_local_complete');
    child.kill('SIGKILL');
    assert.equal((await closed).signal, 'SIGKILL');
    assert.equal(fs.existsSync(`${sourcePath}.backup-scheduler-lock`), true);
    assert.throws(() => startScheduler({ options, intervalSeconds: 60 }), /EEXIST/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await closed;
    }
  }
});

test('scheduler does not retry a busy snapshot when shutdown is requested', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  database.exec('BEGIN IMMEDIATE');
  const originalError = console.error;
  const events = [];
  console.error = value => events.push(JSON.parse(value).event);
  try {
    assert.equal(await runCycle({ source: sourcePath, destDir, exportDir, recipient: 'age1test', pauseWrites: true }, null, () => true), false);
    assert.deepEqual(events, ['sqlite_backup_failed']);
    assert.deepEqual(fs.readdirSync(destDir), []);
  } finally {
    database.exec('ROLLBACK');
    console.error = originalError;
  }
});

test('scheduler terminates a hung worker and reports failure instead of success', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'age'), '#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n', { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath || ''}`;
  t.after(() => { process.env.PATH = previousPath; });
  const originalError = console.error;
  const originalLog = console.log;
  const events = [];
  const statusFile = path.join(directory, 'status.json');
  console.error = value => events.push(JSON.parse(value));
  console.log = value => events.push(JSON.parse(value));
  try {
    assert.equal(await runCycle({ source: sourcePath, destDir, exportDir, recipient: 'age1test' }, null, () => false, 1500, statusFile), false);
    assert.equal(events.length, 1);
    assert.equal(events[0].event, 'sqlite_backup_failed');
    assert.match(events[0].error, /timed out/);
    assert.throws(() => checkStatus({ file: statusFile, maxAgeSeconds: 30 }), /failed/);
    assert.equal(fs.existsSync(path.join(destDir, '.propinet-backup-job.lock')), true);
  } finally {
    console.error = originalError;
    console.log = originalLog;
  }
});

test('scheduler reports unexpected worker termination and leaves status failed', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'age'), '#!/bin/sh\nkill -KILL "$PPID"\n', { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath || ''}`;
  t.after(() => { process.env.PATH = previousPath; });
  const statusFile = path.join(directory, 'status.json');
  const originalError = console.error;
  const events = [];
  console.error = value => events.push(JSON.parse(value));
  try {
    assert.equal(await runCycle({ source: sourcePath, destDir, exportDir, recipient: 'age1test' }, null, () => false, 5000, statusFile), false);
    assert.equal(events[0].event, 'sqlite_backup_failed');
    assert.match(events[0].error, /exited unexpectedly/);
    assert.throws(() => checkStatus({ file: statusFile, maxAgeSeconds: 30 }), /failed/);
  } finally {
    console.error = originalError;
  }
});

test('scheduler status exposes missing, interrupted, failed, stale and transfer-required states', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'age'), "#!/bin/sh\nprintf 'age-encryption.org/v1\\nencrypted-test-output'\n", { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath || ''}`;
  t.after(() => { process.env.PATH = previousPath; });
  const statusFile = path.join(directory, 'status.json');
  assert.throws(() => checkStatus({ file: statusFile, maxAgeSeconds: 60 }), /ENOENT/);
  recordStatus(statusFile, 'sqlite_backup_running');
  assert.throws(() => checkStatus({ file: statusFile, maxAgeSeconds: 60 }), /incomplete/);
  const originalError = console.error;
  const originalLog = console.log;
  console.error = () => {};
  console.log = () => {};
  try {
    const options = { source: sourcePath, destDir, exportDir, recipient: 'age1test' };
    assert.equal(await runCycle(options, null, () => false, 5000, statusFile), true);
    assert.equal(checkStatus({ file: statusFile, maxAgeSeconds: 60 }).event, 'sqlite_backup_local_complete');
    assert.ok(checkStatus({ file: statusFile, maxAgeSeconds: 60, maxSnapshotAgeSeconds: 60 }).snapshotStartedAt);
    assert.throws(() => checkStatus({ file: statusFile, maxAgeSeconds: 60, requireTransfer: true }), /transfer/);
    assert.equal(await runCycle({ ...options, source: `${sourcePath}.missing` }, null, () => false, 5000, statusFile), false);
    assert.throws(() => checkStatus({ file: statusFile, maxAgeSeconds: 60 }), /failed/);
    recordStatus(statusFile, 'sqlite_backup_transfer_verified');
    assert.equal(checkStatus({ file: statusFile, maxAgeSeconds: 60, requireTransfer: true }).event, 'sqlite_backup_transfer_verified');
    const state = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    state.timestamp = Date.now() - 61000;
    fs.writeFileSync(statusFile, JSON.stringify(state));
    assert.throws(() => checkStatus({ file: statusFile, maxAgeSeconds: 60 }), /stale/);
  } finally {
    console.error = originalError;
    console.log = originalLog;
  }
  const unrelated = path.join(directory, 'unrelated');
  fs.writeFileSync(unrelated, 'keep');
  assert.throws(() => recordStatus(unrelated, 'sqlite_backup_running'));
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
});

test('independent recovery checks alert on database, disk and backup status failures', async t => {
  const { directory, database, sourcePath } = makeFixture(t);
  t.after(() => database.close());
  const statusFile = path.join(directory, 'status.json');
  const alertLog = path.join(directory, 'alerts');
  const adapter = path.join(directory, 'alert');
  fs.writeFileSync(adapter, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${alertLog}'\n`, { mode: 0o700 });
  recordStatus(statusFile, 'sqlite_backup_transfer_verified', Date.now());
  const options = { database: sourcePath, statusFile, maxAgeSeconds: 60, maxSnapshotAgeSeconds: 60,
    minFreeBytes: 0, alertCommand: adapter, requireTransfer: true };
  assert.deepEqual(await checkRecoveryHealth(options), { failures: [], alertFailures: [] });
  const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
  status.snapshotStartedAt = Date.now() - 61000;
  fs.writeFileSync(statusFile, JSON.stringify(status));
  const result = await checkRecoveryHealth({ ...options, database: path.join(directory, 'missing.db'), minFreeBytes: Number.MAX_SAFE_INTEGER });
  assert.deepEqual(result.failures.map(item => item.event), [
    'sqlite_database_check_failed', 'sqlite_disk_space_low', 'sqlite_backup_status_unhealthy'
  ]);
  assert.deepEqual(fs.readFileSync(alertLog, 'utf8').trim().split('\n'), result.failures.map(item => item.event));
  assert.deepEqual(result.alertFailures, []);
  fs.writeFileSync(adapter, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const failed = await checkRecoveryHealth({ ...options, database: path.join(directory, 'missing.db') });
  assert.equal(failed.alertFailures.length, 2);
  assert.ok(failed.alertFailures.every(item => item.event === 'sqlite_recovery_alert_failed'));
});

test('scheduler runs immediately, reports failure and stops on SIGTERM', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  const child = spawn(process.execPath, [
    path.join(__dirname, '..', 'scripts', 'schedule-sqlite-backup.js'),
    '--source', `${sourcePath}.missing`, '--dest-dir', destDir,
    '--export-dir', exportDir, '--recipient', 'age1test', '--interval-seconds', '60'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', data => {
    errors += data;
    if (errors.includes('sqlite_backup_failed')) child.kill('SIGTERM');
  });
  const outcome = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Scheduler did not stop.')); }, 5000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
  assert.equal(outcome.signal, null);
  assert.equal(outcome.code, 1);
  assert.match(errors, /sqlite_backup_failed/);
});

test('maintenance blocks application startup through restore and supports a preserved database rollback', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  const backup = await createBackup({ source: sourcePath, destDir });
  database.exec("INSERT INTO owners (name) VALUES ('preserve-current')");
  database.close();
  maintenance.enter(sourcePath);
  assert.throws(() => acquireSqliteInstanceLock(sourcePath), /maintenance or startup lock/);
  await assert.rejects(maintenance.restore(sourcePath, backup.path, '0'.repeat(64)), /does not match/);
  assert.equal(countRows(sourcePath, 'owners'), 3);
  const restored = await maintenance.restore(sourcePath, backup.path, backup.checksum);
  assert.equal(countRows(sourcePath, 'owners'), 2);
  assert.throws(() => acquireSqliteInstanceLock(sourcePath), /maintenance or startup lock/);
  const original = path.join(restored.preserved, path.basename(sourcePath));
  assert.equal(countRows(original, 'owners'), 3);
  const rollback = await createBackup({ source: original, destDir });
  await maintenance.restore(sourcePath, rollback.path, rollback.checksum);
  assert.equal(countRows(sourcePath, 'owners'), 3);
  await maintenance.leave(sourcePath);
  const lease = acquireSqliteInstanceLock(sourcePath);
  lease.release();
});

test('maintenance entry rejects an independent active SQLite writer', async t => {
  const { database, sourcePath } = makeFixture(t);
  t.after(() => database.close());
  const script = `
    const Database = require(${JSON.stringify(require.resolve('better-sqlite3'))});
    const db = new Database(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    process.stdout.write('ready\\n');
    process.on('SIGTERM', () => { db.exec('ROLLBACK'); db.close(); process.exit(0); });
    setInterval(() => {}, 1000);
  `;
  const writer = spawn(process.execPath, ['-e', script, sourcePath], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (writer.exitCode === null && writer.signalCode === null) writer.kill('SIGKILL'); });
  const exited = new Promise((resolve, reject) => {
    writer.once('error', reject);
    writer.once('close', (code, signal) => resolve({ code, signal }));
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Independent writer did not start.')), 5000);
    writer.stdout.once('data', () => { clearTimeout(timer); resolve(); });
    writer.once('error', error => { clearTimeout(timer); reject(error); });
    writer.once('close', () => { clearTimeout(timer); reject(new Error('Independent writer exited before starting.')); });
  });
  try {
    assert.throws(() => maintenance.enter(sourcePath), /database is locked/);
    assert.equal(fs.existsSync(`${sourcePath}.maintenance-lock`), false);
  } finally {
    writer.kill('SIGTERM');
  }
  assert.deepEqual(await exited, { code: 0, signal: null });
  maintenance.enter(sourcePath);
  assert.equal(fs.existsSync(`${sourcePath}.maintenance-lock`), true);
});

test('maintenance refuses a running application and retains the gate after interrupted activation', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  const backup = await createBackup({ source: sourcePath, destDir });
  database.close();
  const lease = acquireSqliteInstanceLock(sourcePath);
  assert.throws(() => maintenance.enter(sourcePath), /instance lock exists/);
  lease.release();
  maintenance.enter(sourcePath);
  const originalLink = fs.linkSync;
  fs.linkSync = function (from, to) {
    if (to === sourcePath) throw Object.assign(new Error('injected interruption'), { code: 'EIO' });
    return originalLink.call(this, from, to);
  };
  try {
    await assert.rejects(maintenance.restore(sourcePath, backup.path, backup.checksum), /interruption/);
  } finally {
    fs.linkSync = originalLink;
  }
  assert.equal(fs.existsSync(`${sourcePath}.maintenance-lock`), true);
  assert.throws(() => acquireSqliteInstanceLock(sourcePath), /maintenance or startup lock/);
  await assert.rejects(maintenance.leave(sourcePath), /incomplete maintenance restore/);
  await assert.rejects(maintenance.restore(sourcePath, backup.path, backup.checksum), /incomplete maintenance restore/);
  const preserved = fs.readdirSync(path.dirname(sourcePath)).find(name => name.startsWith('.propinet-preserved-'));
  fs.renameSync(path.join(path.dirname(sourcePath), preserved, path.basename(sourcePath)), sourcePath);
  fs.unlinkSync(`${sourcePath}.maintenance-incomplete`);
  await maintenance.leave(sourcePath);
});

test('maintenance cannot leave after a restore separates a sidecar from the original database', async t => {
  const { database, sourcePath, destDir } = makeFixture(t);
  const backup = await createBackup({ source: sourcePath, destDir });
  database.close();
  maintenance.enter(sourcePath);
  const originalMkdir = fs.mkdirSync;
  const originalRename = fs.renameSync;
  fs.mkdirSync = function (directory, options) {
    const result = originalMkdir.call(this, directory, options);
    if (path.basename(directory).startsWith('.propinet-preserved-')) fs.writeFileSync(`${sourcePath}-wal`, 'synthetic sidecar');
    return result;
  };
  fs.renameSync = function (from, to) {
    if (from === sourcePath) throw Object.assign(new Error('injected rename failure'), { code: 'EIO' });
    return originalRename.call(this, from, to);
  };
  try {
    await assert.rejects(maintenance.restore(sourcePath, backup.path, backup.checksum), /rename failure/);
  } finally {
    fs.mkdirSync = originalMkdir;
    fs.renameSync = originalRename;
  }
  assert.equal(fs.existsSync(sourcePath), true);
  const preserved = fs.readFileSync(`${sourcePath}.maintenance-incomplete`, 'utf8').trim();
  assert.equal(fs.readFileSync(path.join(preserved, 'source.db-wal'), 'utf8'), 'synthetic sidecar');
  await assert.rejects(maintenance.leave(sourcePath), /incomplete maintenance restore/);
  assert.throws(() => acquireSqliteInstanceLock(sourcePath), /maintenance or startup lock/);
});

test('backup job fails when a valid snapshot changes before encryption', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  t.after(() => database.close());
  const exportDir = path.join(directory, 'exports');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(destDir);
  fs.mkdirSync(exportDir);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'age'), "#!/bin/sh\nprintf 'age-encryption.org/v1\\nencrypted-test-output'\n", { mode: 0o700 });
  const transfer = path.join(bin, 'transfer');
  const transferred = path.join(directory, 'transferred');
  fs.writeFileSync(transfer, `#!/bin/sh\ntouch "${transferred}"\n`, { mode: 0o700 });
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${previousPath || ''}`;
  t.after(() => { process.env.PATH = previousPath; });
  const originalLink = fs.linkSync;
  fs.linkSync = function (from, to) {
    const result = originalLink.call(this, from, to);
    if (path.basename(to).startsWith('source.db.backup-') && to.endsWith('.sqlite')) {
      const changed = new Database(to);
      changed.exec("INSERT INTO owners (name) VALUES ('changed-snapshot')");
      changed.close();
    }
    return result;
  };
  try {
    await assert.rejects(runBackup({ source: sourcePath, destDir, exportDir, recipient: 'age1test', transferCommand: transfer }), /changed between snapshot/);
    assert.equal(fs.existsSync(transferred), false);
  } finally {
    fs.linkSync = originalLink;
  }
});

test('killed maintenance process leaves a durable gate and preserved original', async t => {
  const { directory, database, sourcePath, destDir } = makeFixture(t);
  const backup = await createBackup({ source: sourcePath, destDir });
  database.close();
  maintenance.enter(sourcePath);
  const program = `
    const fs = require('node:fs');
    const original = fs.linkSync;
    fs.linkSync = (from, to) => {
      if (to === process.argv[1]) process.kill(process.pid, 'SIGKILL');
      return original(from, to);
    };
    require('./scripts/sqlite-maintenance').restore(process.argv[1], process.argv[2], process.argv[3]);
  `;
  const killed = spawnSync(process.execPath, ['-e', program, sourcePath, backup.path, backup.checksum], {
    cwd: path.join(__dirname, '..')
  });
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(fs.existsSync(`${sourcePath}.maintenance-lock`), true);
  assert.equal(fs.existsSync(`${sourcePath}.maintenance-operation`), true);
  assert.throws(() => acquireSqliteInstanceLock(sourcePath), /maintenance or startup lock/);
  const preserved = fs.readdirSync(directory).find(name => name.startsWith('.propinet-preserved-'));
  assert.ok(preserved);
  assert.equal(countRows(path.join(directory, preserved, path.basename(sourcePath)), 'owners'), 2);
  await assert.rejects(maintenance.leave(sourcePath), /EEXIST/);
});
