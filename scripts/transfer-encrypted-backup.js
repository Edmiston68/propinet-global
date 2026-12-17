#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { sha256 } = require('./backup-sqlite');
const { assertAgeHeader } = require('./export-sqlite');
const { assertBackupTransferApproved } = require('../src/backup-transfer-approval');

const runAdapter = (command, args, environment = process.env) => new Promise((resolve, reject) => {
  if (args[0] === 'upload') assertBackupTransferApproved(environment);
  const child = spawn(command, args, {
    stdio: 'ignore', shell: false, env: { ...process.env, ...environment }
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
  child.once('error', error => {
    clearTimeout(timer);
    reject(new Error(`Transfer adapter could not start (${error.code || error.name}).`));
  });
  child.once('close', (code, signal) => {
    clearTimeout(timer);
    if (code !== 0) {
      const error = new Error(`Transfer adapter failed (${signal || `exit ${code}`}).`);
      if (code === 75 && !signal) error.code = 'TRANSIENT_TRANSFER';
      reject(error);
    }
    else resolve();
  });
});

const transferEncrypted = async ({ file, command, expectedChecksum, environment = process.env }) => {
  assertBackupTransferApproved(environment);
  if (!file || !command || !path.isAbsolute(command) || !/^[a-fA-F0-9]{64}$/.test(expectedChecksum || '')) {
    throw new Error('Encrypted file, absolute adapter path and SHA-256 are required.');
  }
  const source = path.resolve(file);
  const stat = fs.lstatSync(source);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Encrypted backup must be a regular file, not a link.');
  assertAgeHeader(source);
  if (await sha256(source) !== expectedChecksum.toLowerCase()) throw new Error('Encrypted backup SHA-256 does not match.');
  const key = `propinet-${crypto.randomBytes(16).toString('hex')}.age`;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-transfer-'));
  fs.chmodSync(directory, 0o700);
  const downloaded = path.join(directory, 'download.age');
  try {
    await runAdapter(command, ['upload', source, key], environment);
    await runAdapter(command, ['download', key, downloaded], environment);
    const retrieved = fs.lstatSync(downloaded);
    if (!retrieved.isFile() || retrieved.isSymbolicLink() || await sha256(downloaded) !== expectedChecksum.toLowerCase()) {
      throw new Error('Downloaded encrypted backup checksum does not match.');
    }
    if (await sha256(source) !== expectedChecksum.toLowerCase()) throw new Error('Encrypted backup changed during transfer.');
    return { key, checksum: expectedChecksum.toLowerCase() };
  } finally {
    try {
      fs.unlinkSync(downloaded);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    fs.rmdirSync(directory);
  }
};

module.exports = { transferEncrypted, runAdapter };
