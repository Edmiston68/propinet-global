const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const Database = require('better-sqlite3');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { createAdapter, isTransient } = require('../scripts/transfer-r2-backup');
const { runBackup } = require('../scripts/run-sqlite-backup');

const config = {
  STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
  R2_ENDPOINT: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`,
  R2_BUCKET_NAME: 'synthetic-bucket',
  R2_BACKUP_PREFIX: 'staging/encrypted',
  R2_ACCESS_KEY_ID: 'synthetic-access',
  R2_SECRET_ACCESS_KEY: 'synthetic-secret'
};
const key = `propinet-${'b'.repeat(32)}.age`;
const ciphertext = Buffer.from('age-encryption.org/v1\nsynthetic encrypted data');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const fixture = t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-r2-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
};
test('only transient R2 network and service failures are retryable', () => {
  for (const error of [{ name: 'AbortError' }, { code: 'ECONNRESET' }, { $metadata: { httpStatusCode: 503 } }]) {
    assert.equal(isTransient(error), true);
  }
  for (const error of [{ $metadata: { httpStatusCode: 403 } }, { $metadata: { httpStatusCode: 412 } }, { code: 'ENOSPC' }]) {
    assert.equal(isTransient(error), false);
  }
});
const mockStorage = () => {
  const objects = new Map();
  const calls = [];
  return {
    objects, calls,
    async send(command, options) {
      calls.push({ command, options });
      const input = command.input;
      if (command instanceof PutObjectCommand) {
        if (objects.has(input.Key)) throw new Error('precondition failed');
        const chunks = [];
        for await (const chunk of input.Body) chunks.push(chunk);
        objects.set(input.Key, { data: Buffer.concat(chunks), metadata: input.Metadata });
        return {};
      }
      if (command instanceof GetObjectCommand) {
        const object = objects.get(input.Key);
        if (!object) throw new Error('not found');
        return { Body: Readable.from([object.data]), Metadata: object.metadata };
      }
      throw new Error('unexpected command');
    }
  };
};

test('R2 adapter conditionally uploads and verifies a downloaded encrypted backup', async t => {
  const dir = fixture(t);
  const source = path.join(dir, 'source.age');
  const target = path.join(dir, 'download.age');
  fs.writeFileSync(source, ciphertext);
  const client = mockStorage();
  const adapter = createAdapter(config, client);
  await adapter.upload(source, key);
  assert.equal(client.calls[0].command.input.IfNoneMatch, '*');
  assert.equal(client.calls[0].command.input.Bucket, config.R2_BUCKET_NAME);
  assert.equal(client.calls[0].command.input.Key, `${config.R2_BACKUP_PREFIX}/${key}`);
  assert.equal(client.calls[0].command.input.Metadata.sha256, digest(ciphertext));
  assert.ok(client.calls[0].options.abortSignal);
  await adapter.download(key, target);
  assert.deepEqual(fs.readFileSync(target), ciphertext);
  assert.equal(fs.statSync(target).mode & 0o077, 0);
  await assert.rejects(adapter.upload(source, key), /precondition failed/);
  await assert.rejects(adapter.download(key, target), /EEXIST/);
  assert.deepEqual(fs.readFileSync(target), ciphertext);
});

test('R2 adapter rejects missing or unsafe configuration and invalid object keys', async () => {
  for (const field of [
    'R2_ENDPOINT',
    'R2_BUCKET_NAME',
    'R2_BACKUP_PREFIX',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY'
  ]) {
    assert.throws(() => createAdapter({ ...config, [field]: '' }, mockStorage()), /required/);
  }
  assert.throws(
    () => createAdapter({ ...config, STAGING_BACKUP_R2_WRITE_APPROVED: 'false' }, mockStorage()),
    /STAGING_BACKUP_R2_WRITE_APPROVED=true/
  );
  for (const field of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) {
    for (const value of ['   ', ` ${config[field]}`, `${config[field]}\n`, 'placeholder',
      'replace-with-secret', 'your_access_key', '<secret>', 'aaaaaaaa']) {
      assert.throws(() => createAdapter({ ...config, [field]: value }, mockStorage()), /credentials/);
    }
  }
  for (const endpoint of ['http://example.com', 'https://example.com', `${config.R2_ENDPOINT}/path`]) {
    assert.throws(() => createAdapter({ ...config, R2_ENDPOINT: endpoint }, mockStorage()), /endpoint/);
  }
  assert.throws(() => createAdapter({ ...config, R2_BACKUP_PREFIX: '../other' }, mockStorage()), /prefix/);
  assert.throws(
    () => createAdapter({ ...config, R2_BACKUP_PREFIX: 'production/propinet' }, mockStorage()),
    /staging backup prefix/
  );
  const client = mockStorage();
  const adapter = createAdapter(config, client);
  await assert.rejects(adapter.download('../other', '/unused'), /object key/);
  assert.equal(client.calls.length, 0);
});

test('R2 adapter blocks standalone upload and download without explicit approval', async t => {
  const dir = fixture(t);
  const source = path.join(dir, 'source.age');
  fs.writeFileSync(source, ciphertext);
  assert.throws(
    () => createAdapter({ ...config, STAGING_BACKUP_R2_WRITE_APPROVED: '' }, mockStorage()),
    /STAGING_BACKUP_R2_WRITE_APPROVED=true/
  );
  for (const args of [
    ['upload', source, key],
    ['download', key, path.join(dir, 'download.age')]
  ]) {
    const result = spawnSync(process.execPath, [
      path.resolve(__dirname, '../scripts/transfer-r2-backup.js'),
      ...args
    ], {
      env: { ...config, STAGING_BACKUP_R2_WRITE_APPROVED: '' },
      encoding: 'utf8'
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /transfer failed/);
  }
});

test('R2 adapter refuses uploads if approval is revoked after initialization', async () => {
  const environment = { ...config };
  const client = mockStorage();
  const adapter = createAdapter(environment, client);
  environment.STAGING_BACKUP_R2_WRITE_APPROVED = 'false';
  await assert.rejects(adapter.upload('/unused', key), /STAGING_BACKUP_R2_WRITE_APPROVED=true/);
  assert.equal(client.calls.length, 0);
});

test('R2 adapter CLI fails without disclosing provided credentials', () => {
  const result = spawnSync(process.execPath, [
    path.resolve(__dirname, '../scripts/transfer-r2-backup.js'), 'download', key, '/unused'
  ], {
    env: { ...config, R2_ENDPOINT: 'https://invalid.example' },
    encoding: 'utf8'
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /transfer failed/);
  assert.equal((result.stdout + result.stderr).includes(config.R2_SECRET_ACCESS_KEY), false);
  assert.equal((result.stdout + result.stderr).includes(config.R2_ACCESS_KEY_ID), false);
});

test('R2 adapter rejects plaintext, corrupted downloads and failed requests without damaging files', async t => {
  const dir = fixture(t);
  const source = path.join(dir, 'source.age');
  const target = path.join(dir, 'download.age');
  const client = mockStorage();
  const adapter = createAdapter(config, client);
  fs.writeFileSync(source, 'plaintext');
  await assert.rejects(adapter.upload(source, key), /not an age encrypted backup/);
  assert.equal(client.calls.length, 0);
  fs.writeFileSync(source, ciphertext);
  await adapter.upload(source, key);
  client.objects.get(`${config.R2_BACKUP_PREFIX}/${key}`).data = Buffer.from('corrupt');
  await assert.rejects(adapter.download(key, target), /SHA-256/);
  assert.equal(fs.existsSync(target), false);
  client.objects.get(`${config.R2_BACKUP_PREFIX}/${key}`).metadata = {};
  await assert.rejects(adapter.download(key, target), /missing its SHA-256/);
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(fs.readFileSync(source), ciphertext);
  const failed = createAdapter(config, { send: async () => { throw new Error('synthetic outage'); } });
  await assert.rejects(failed.upload(source, key), /synthetic outage/);
  await assert.rejects(failed.download(key, target), /synthetic outage/);
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(fs.readFileSync(source), ciphertext);
});

test('AWS SDK serializes conditional R2 upload and checksum metadata', async t => {
  const dir = fixture(t);
  const source = path.join(dir, 'source.age');
  fs.writeFileSync(source, ciphertext);
  let captured;
  const client = new S3Client({
    region: 'auto',
    endpoint: config.R2_ENDPOINT,
    forcePathStyle: true,
    credentials: { accessKeyId: config.R2_ACCESS_KEY_ID, secretAccessKey: config.R2_SECRET_ACCESS_KEY },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    maxAttempts: 1,
    requestHandler: {
      async handle(request) {
        captured = request;
        const chunks = [];
        for await (const chunk of request.body) chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks), ciphertext);
        return { response: { statusCode: 200, headers: {}, body: Readable.from([]) } };
      }
    }
  });
  t.after(() => client.destroy());
  await createAdapter(config, client).upload(source, key);
  assert.equal(captured.method, 'PUT');
  assert.equal(captured.path, `/${config.R2_BUCKET_NAME}/${config.R2_BACKUP_PREFIX}/${key}`);
  assert.equal(captured.headers['if-none-match'], '*');
  assert.equal(captured.headers['x-amz-meta-sha256'], digest(ciphertext));
});

const ageAvailable = spawnSync('age', ['--version'], { stdio: 'ignore' }).status === 0
  && !spawnSync('age-keygen', ['--help'], { stdio: 'ignore' }).error;
if (process.env.REQUIRE_AGE_TESTS === 'true' && !ageAvailable) {
  throw new Error('REQUIRE_AGE_TESTS=true requires age and age-keygen.');
}

test('backup job uses R2 adapter readback and retains local copies on failed upload', { skip: !ageAvailable }, async t => {
  const dir = fixture(t);
  const backupDir = path.join(dir, 'backups');
  const exportDir = path.join(dir, 'exports');
  fs.mkdirSync(backupDir);
  fs.mkdirSync(exportDir);
  const database = path.join(dir, 'source.db');
  const db = new Database(database);
  db.exec('CREATE TABLE fixture (value TEXT); INSERT INTO fixture VALUES (\'synthetic\')');
  db.close();
  const identity = path.join(dir, 'identity');
  execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore' });
  const recipient = execFileSync('age-keygen', ['-y', identity], { encoding: 'utf8' }).trim();
  const adapterPath = path.join(dir, 'adapter');
  const remoteDir = path.join(dir, 'remote');
  fs.mkdirSync(remoteDir);
  const adapterModule = path.resolve(__dirname, '../scripts/transfer-r2-backup.js');
  const sdkModule = require.resolve('@aws-sdk/client-s3');
  fs.writeFileSync(adapterPath, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { PutObjectCommand } = require(${JSON.stringify(sdkModule)});
const { createAdapter } = require(${JSON.stringify(adapterModule)});
const config = ${JSON.stringify(config)};
const remote = ${JSON.stringify(remoteDir)};
const client = { async send(command) {
  const file = path.join(remote, path.basename(command.input.Key));
  if (command instanceof PutObjectCommand) {
    if (fs.existsSync(path.join(remote, 'fail'))) throw new Error('synthetic failure');
    const chunks = [];
    for await (const chunk of command.input.Body) chunks.push(chunk);
    fs.writeFileSync(file, JSON.stringify({ data: Buffer.concat(chunks).toString('base64'), metadata: command.input.Metadata }), { flag: 'wx' });
    return {};
  }
  const object = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { Body: Readable.from([Buffer.from(object.data, 'base64')]), Metadata: object.metadata };
}};
const [action, ...args] = process.argv.slice(2);
createAdapter(config, client)[action](...args).catch(() => { process.exitCode = 1; });
`, { mode: 0o700 });
  const options = {
    source: database,
    destDir: backupDir,
    exportDir,
    recipient,
    transferCommand: adapterPath,
    environment: config
  };
  const result = await runBackup(options);
  const remote = JSON.parse(fs.readFileSync(path.join(remoteDir, result.transfer.key), 'utf8'));
  assert.equal(digest(Buffer.from(remote.data, 'base64')), result.encrypted.checksum);
  assert.equal(digest(fs.readFileSync(result.backup.path)), result.backup.checksum);
  fs.writeFileSync(path.join(remoteDir, 'fail'), '');
  await assert.rejects(runBackup(options), /adapter failed/);
  assert.equal(fs.readdirSync(backupDir).filter(name => name.endsWith('.sqlite')).length, 2);
  assert.equal(fs.readdirSync(exportDir).filter(name => name.endsWith('.age')).length, 2);
  assert.equal(digest(fs.readFileSync(result.backup.path)), result.backup.checksum);
});

test('real R2 adapter executable transfers encrypted backup for independent synthetic restore', { skip: !ageAvailable }, async t => {
  const dir = fixture(t);
  const backupDir = path.join(dir, 'backups');
  const exportDir = path.join(dir, 'exports');
  const remoteDir = path.join(dir, 'remote');
  const recoveryDir = path.join(dir, 'recovery');
  const custodyDir = path.join(dir, 'custody');
  for (const directory of [backupDir, exportDir, remoteDir, recoveryDir, custodyDir]) fs.mkdirSync(directory);
  const database = path.join(dir, 'source.db');
  const db = new Database(database);
  db.exec("CREATE TABLE fixture (value TEXT); INSERT INTO fixture VALUES ('synthetic')");
  db.close();
  const identity = path.join(custodyDir, 'identity');
  execFileSync('age-keygen', ['-o', identity], { stdio: 'ignore' });
  const recipient = execFileSync('age-keygen', ['-y', identity], { encoding: 'utf8' }).trim();
  const preload = path.join(dir, 'mock-r2.cjs');
  fs.writeFileSync(preload, `
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const load = Module._load;
class PutObjectCommand { constructor(input) { this.input = input; } }
class GetObjectCommand { constructor(input) { this.input = input; } }
class S3Client {
  async send(command) {
    const file = path.join(process.env.TEST_REMOTE_DIR, path.basename(command.input.Key));
    if (command instanceof PutObjectCommand) {
      const chunks = [];
      for await (const chunk of command.input.Body) chunks.push(chunk);
      fs.writeFileSync(file, JSON.stringify({ data: Buffer.concat(chunks).toString('base64'), metadata: command.input.Metadata }), { flag: 'wx' });
      return {};
    }
    const object = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { Body: Readable.from([Buffer.from(object.data, 'base64')]), Metadata: object.metadata };
  }
}
Module._load = function(request, parent, isMain) {
  if (request === '@aws-sdk/client-s3') return { S3Client, PutObjectCommand, GetObjectCommand };
  return load.call(this, request, parent, isMain);
};
`);
  const adapter = path.resolve(__dirname, '../scripts/transfer-r2-backup.js');
  const env = { ...process.env, ...config, NODE_OPTIONS: `--require=${preload}`, TEST_REMOTE_DIR: remoteDir };
  const output = execFileSync(process.execPath, [
    path.resolve(__dirname, '../scripts/run-sqlite-backup.js'),
    '--source', database, '--dest-dir', backupDir, '--export-dir', exportDir,
    '--recipient', recipient, '--transfer-command', adapter
  ], { env, encoding: 'utf8' });
  const result = JSON.parse(output);
  assert.equal(result.event, 'sqlite_backup_transfer_verified');
  fs.renameSync(database, `${database}.unavailable`);
  fs.renameSync(backupDir, `${backupDir}.unavailable`);
  fs.renameSync(exportDir, `${exportDir}.unavailable`);
  assert.equal(fs.existsSync(database), false);
  assert.equal(fs.existsSync(backupDir), false);
  assert.equal(fs.existsSync(exportDir), false);
  const downloaded = path.join(recoveryDir, 'retrieved.age');
  execFileSync(adapter, ['download', result.transfer.key, downloaded], { env });
  const target = path.join(recoveryDir, 'restored.db');
  execFileSync(process.execPath, [
    path.resolve(__dirname, '../scripts/restore-encrypted-sqlite.js'),
    '--encrypted', downloaded, '--identity', identity, '--target', target,
    '--encrypted-sha256', result.encrypted.checksum, '--backup-sha256', result.backup.checksum
  ], { env, stdio: 'pipe' });
  const restored = new Database(target, { readonly: true });
  try {
    assert.equal(restored.prepare('SELECT value FROM fixture').get().value, 'synthetic');
    assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
  } finally {
    restored.close();
  }
  const remoteObject = path.join(remoteDir, result.transfer.key);
  fs.renameSync(remoteObject, `${remoteObject}.unavailable`);
  const missingTarget = path.join(recoveryDir, 'missing.age');
  const missing = spawnSync(adapter, ['download', result.transfer.key, missingTarget], { env, encoding: 'utf8' });
  assert.ifError(missing.error);
  assert.notEqual(missing.status, 0);
  assert.equal(fs.existsSync(missingTarget), false);
});
