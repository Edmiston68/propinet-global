const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { scanIndex } = require('../scripts/check-sqlite-index');

test('index scan detects staged and existing indexed backups without inspecting working files', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-git-index-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: directory, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', args, { cwd: directory, env, encoding: 'utf8' });
  git('init', '-q');
  fs.mkdirSync(path.join(directory, 'custom'));
  const files = {
    'renamed.data': Buffer.concat([Buffer.from('SQLite format 3\0', 'latin1'), Buffer.alloc(20)]),
    'renamed.data-shm': Buffer.from('dummy'),
    'renamed.data-journal': Buffer.from('dummy'),
    'custom/backup.sqlite': Buffer.from('dummy'),
    'custom/copy.db-wal': Buffer.from('dummy'),
    'custom/copy.db-shm': Buffer.from('dummy'),
    'custom/.propinet-sqlite-backup-20260101T123456789Z-42-abcdef.partial': Buffer.from('partial'),
    'custom/.propinet-sqlite-restore-1-42-abcdef.partial': Buffer.from('partial'),
    'custom/.propinet-sqlite-decrypt-abcdef.partial': Buffer.from('partial'),
    'custom/.propinet-encrypted-export-abcdef.partial': Buffer.from('partial'),
    'renamed-wal.data': Buffer.from('377f068200000000', 'hex'),
    'renamed-journal.data': Buffer.from('d9d505f920a163d70000000000000000', 'hex'),
    'custom/backup.db.bak': Buffer.from('partial'),
    'custom/backup.sqlite.partial': Buffer.from('partial'),
    'notes.js': Buffer.from('safe')
  };
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(directory, name), content);
  git('add', '--', ...Object.keys(files));
  const tree = git('write-tree').trim();
  git('read-tree', tree);
  fs.writeFileSync(path.join(directory, 'renamed.data'), 'working copy is not the index');
  const found = await scanIndex(directory);
  assert.deepEqual(found.map(item => item.name).sort(), Object.keys(files).filter(name => name !== 'notes.js').sort());
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'check-sqlite-index.js')], {
    cwd: directory, env, encoding: 'utf8'
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /renamed\.data/);
  assert.equal(fs.readFileSync(path.join(directory, 'renamed.data'), 'utf8'), 'working copy is not the index');
});

test('opt-in pre-commit installer blocks indexed data and never overwrites an existing hook', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-git-hook-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: directory, GIT_CONFIG_NOSYSTEM: '1' };
  execFileSync('git', ['init', '-q'], { cwd: directory, env });
  fs.mkdirSync(path.join(directory, 'scripts'));
  fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'check-sqlite-index.js'),
    path.join(directory, 'scripts', 'check-sqlite-index.js'));
  const installer = path.join(__dirname, '..', 'scripts', 'install-sqlite-hook.js');
  const install = () => spawnSync(process.execPath, [installer], { cwd: directory, env, encoding: 'utf8' });
  assert.equal(install().status, 0);
  const hook = path.join(directory, '.git', 'hooks', 'pre-commit');
  const content = fs.readFileSync(hook, 'utf8');
  assert.equal(install().status, 1);
  assert.equal(fs.readFileSync(hook, 'utf8'), content);
  fs.writeFileSync(path.join(directory, 'renamed'), Buffer.from('SQLite format 3\0', 'latin1'));
  execFileSync('git', ['add', '--', 'renamed'], { cwd: directory, env });
  const result = spawnSync(hook, [], { cwd: directory, env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /renamed/);
});

test('index scan accepts unrelated files and fails closed outside a repository', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-git-index-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: directory, GIT_CONFIG_NOSYSTEM: '1' };
  await assert.rejects(scanIndex(directory), /Unable to inspect Git index/);
  execFileSync('git', ['init', '-q'], { cwd: directory, env });
  fs.writeFileSync(path.join(directory, 'notes.partial'), 'safe');
  execFileSync('git', ['add', '--', 'notes.partial'], { cwd: directory, env });
  assert.deepEqual(await scanIndex(directory), []);
});

test('index guard detects staged secrets and sensitive files without revealing content', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-git-secrets-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: directory, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', args, { cwd: directory, env, encoding: 'utf8' });
  git('init', '-q');
  fs.mkdirSync(path.join(directory, 'config'));
  const secret = 'qZ9m' + '7VK2pLj4N8x5R0sH';
  const files = {
    'config/.env.production': 'NOT_A_SECRET=1',
    'config/client.p12': 'fixture',
    'private.txt': '-----BEGIN ' + 'PRIVATE KEY-----\nfixture\n-----END ' + 'PRIVATE KEY-----',
    'age-identity.txt': 'AGE-' + 'SECRET-KEY-1' + 'Q'.repeat(58),
    'config.js': `JWT_SECRET="${secret}"`,
    'provider.txt': 'ghp_' + 'A1'.repeat(18),
    '.env.example': 'JWT_SECRET="replace-with-a-random-secret"',
    'safe.js': 'const message = "hello";'
  };
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(directory, name), content);
  git('add', '--', ...Object.keys(files));
  fs.writeFileSync(path.join(directory, 'config.js'), 'working copy has no secret');
  const findings = await scanIndex(directory);
  assert.deepEqual(findings.map(item => item.name).sort(), [
    'age-identity.txt', 'config/.env.production', 'config.js', 'config/client.p12', 'private.txt', 'provider.txt'
  ].sort());
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'check-sqlite-index.js')], {
    cwd: directory, env, encoding: 'utf8'
  });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.includes(secret), false);
  assert.equal(result.stderr.includes('BEGIN ' + 'PRIVATE KEY'), false);
});

test('all-secrets mode detects credentials already recorded in the index', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-git-ci-secrets-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: directory,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Synthetic Test',
    GIT_AUTHOR_EMAIL: 'synthetic@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic Test',
    GIT_COMMITTER_EMAIL: 'synthetic@example.invalid'
  };
  const git = (...args) => execFileSync('git', args, { cwd: directory, env, encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(directory, 'credentials.txt'), 'ghp_' + 'A1'.repeat(18));
  fs.writeFileSync(
    path.join(directory, 'synthetic.txt'),
    'postgres://propinet_ci:ci-only-postgres-password@127.0.0.1:5432/propinet_test_ci'
  );
  git('add', 'credentials.txt', 'synthetic.txt');
  git('commit', '-qm', 'synthetic fixture');

  assert.deepEqual(await scanIndex(directory), []);
  const findings = await scanIndex(directory, { scanAllSecrets: true });
  assert.deepEqual(findings.map(item => item.name), ['credentials.txt']);
});

test('security guard can scan its own staged implementation and tests', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-git-guard-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: directory, GIT_CONFIG_NOSYSTEM: '1' };
  execFileSync('git', ['init', '-q'], { cwd: directory, env });
  fs.mkdirSync(path.join(directory, 'scripts'));
  fs.mkdirSync(path.join(directory, 'test'));
  for (const name of ['scripts/check-sqlite-index.js', 'test/sqlite-index.test.js']) {
    fs.copyFileSync(path.join(__dirname, '..', name), path.join(directory, name));
  }
  execFileSync('git', ['add', '--', 'scripts/check-sqlite-index.js', 'test/sqlite-index.test.js'], { cwd: directory, env });
  assert.deepEqual(await scanIndex(directory), []);
});
