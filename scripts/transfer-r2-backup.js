#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { sha256 } = require('./backup-sqlite');
const { assertAgeHeader } = require('./export-sqlite');
const { assertBackupTransferApproved } = require('../src/backup-transfer-approval');

const isTransient = error => (
  ['AbortError', 'TimeoutError', 'RequestTimeout', 'NetworkingError', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(error?.name)
  || ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(error?.code)
  || [429, 500, 502, 503, 504].includes(error?.$metadata?.httpStatusCode)
);

const configuration = env => {
  assertBackupTransferApproved(env);
  const { R2_ENDPOINT: endpoint, R2_BUCKET_NAME: bucket, R2_BACKUP_PREFIX: prefix,
    R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (!endpoint || !bucket || !prefix || !accessKeyId || !secretAccessKey) {
    throw new Error('R2 endpoint, bucket, prefix and credentials are required.');
  }
  if ([accessKeyId, secretAccessKey].some(value => typeof value !== 'string' || !value.trim() || value !== value.trim())) {
    throw new Error('R2 credentials must be non-empty strings without surrounding whitespace.');
  }
  if ([accessKeyId, secretAccessKey].some(value =>
    /^(?:placeholder|replace|change|your|example|dummy|sample|todo|test(?:[-_]|$)|xxx|<|\$\{)/i.test(value)
    || /^(.)\1+$/.test(value))) {
    throw new Error('R2 credentials must not contain placeholder values.');
  }
  if (!/^https:\/\/[a-f0-9]{32}\.(?:eu\.)?r2\.cloudflarestorage\.com$/i.test(endpoint)) {
    throw new Error('R2 endpoint must be an HTTPS Cloudflare account endpoint without a path.');
  }
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
    || !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(prefix)
    || prefix.split('/')[0] !== 'staging'
    || Buffer.byteLength(prefix, 'utf8') > 900) {
    throw new Error('R2 bucket or staging backup prefix is invalid.');
  }
  return { endpoint, bucket, prefix, accessKeyId, secretAccessKey };
};

const createAdapter = (env = process.env, client) => {
  const config = configuration(env);
  const storage = client || new S3Client({
    region: 'auto',
    endpoint: config.endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED'
  });
  const objectKey = key => {
    if (!/^propinet-[a-f0-9]{32}\.age$/.test(key || '')) {
      throw new Error('Invalid encrypted backup object key.');
    }
    return `${config.prefix}/${key}`;
  };
  const upload = async (file, key) => {
    assertBackupTransferApproved(env);
    const remoteKey = objectKey(key);
    const source = path.resolve(file);
    const stat = fs.lstatSync(source);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new Error('Encrypted backup must be a regular file without links.');
    }
    assertAgeHeader(source);
    const checksum = await sha256(source);
    const body = fs.createReadStream(source);
    let streamError;
    let sent = false;
    body.on('error', error => { streamError = error; });
    const closed = new Promise(resolve => body.once('close', resolve));
    try {
      await storage.send(new PutObjectCommand({
        Bucket: config.bucket,
        Key: remoteKey,
        Body: body,
        ContentLength: stat.size,
        ContentType: 'application/octet-stream',
        IfNoneMatch: '*',
        Metadata: { sha256: checksum }
      }), { abortSignal: AbortSignal.timeout(90000) });
      sent = true;
      if (await sha256(source) !== checksum) throw new Error('Encrypted backup changed during upload.');
    } finally {
      body.destroy();
      await closed;
      if (sent && streamError) throw streamError;
    }
  };
  const download = async (key, destination) => {
    const remoteKey = objectKey(key);
    const target = path.resolve(destination);
    const fd = fs.openSync(target, 'wx', 0o600);
    let complete = false;
    let body;
    try {
      const signal = AbortSignal.timeout(90000);
      const result = await storage.send(new GetObjectCommand({
        Bucket: config.bucket,
        Key: remoteKey
      }), { abortSignal: signal });
      body = result.Body;
      if (!result.Body || !/^[a-f0-9]{64}$/.test(result.Metadata?.sha256 || '')) {
        throw new Error('R2 backup is missing its SHA-256 metadata or content.');
      }
      await pipeline(result.Body, fs.createWriteStream(target, { fd, autoClose: false }), { signal });
      if (await sha256(target) !== result.Metadata.sha256) {
        throw new Error('R2 backup SHA-256 does not match its metadata.');
      }
      assertAgeHeader(target);
      complete = true;
    } finally {
      body?.destroy();
      fs.closeSync(fd);
      if (!complete) fs.unlinkSync(target);
    }
  };
  return { upload, download };
};

const main = async () => {
  const [action, ...args] = process.argv.slice(2);
  if (!['upload', 'download'].includes(action) || args.length !== 2 || args.some(arg => !arg)) {
    throw new Error('Expected upload <encrypted-file> <object-key> or download <object-key> <new-file>.');
  }
  const adapter = createAdapter();
  await adapter[action](...args);
};

if (require.main === module) {
  main().catch(error => {
    console.error('R2 encrypted backup transfer failed; inspect configuration and provider access.');
    process.exitCode = isTransient(error) ? 75 : 1;
  });
}

module.exports = { createAdapter, isTransient };
