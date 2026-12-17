#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { sha256 } = require('./backup-sqlite');
const { restoreBackup } = require('./restore-sqlite');

const restoreEncrypted = async ({ encrypted, identity, target, encryptedChecksum, backupChecksum, timeoutMs = 120000 }) => {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
    throw new Error('Decryption timeout must be a positive integer.');
  }
  if (!encrypted || !identity || !target || !/^[a-fA-F0-9]{64}$/.test(encryptedChecksum || '')
    || !/^[a-fA-F0-9]{64}$/.test(backupChecksum || '')) {
    throw new Error('Encrypted file, identity, target and both SHA-256 checksums are required.');
  }
  const source = path.resolve(encrypted);
  const stat = fs.lstatSync(source);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Encrypted backup must be a regular file, not a link.');
  if (await sha256(source) !== encryptedChecksum.toLowerCase()) {
    throw new Error('Encrypted backup SHA-256 does not match.');
  }
  const identityPath = path.resolve(identity);
  const identityStat = fs.lstatSync(identityPath);
  if (!identityStat.isFile() || identityStat.isSymbolicLink() || identityStat.nlink !== 1
    || (identityStat.mode & 0o077) !== 0
    || (typeof process.getuid === 'function' && identityStat.uid !== process.getuid())) {
    throw new Error('Recovery identity must be a private, owned regular file without links.');
  }
  if (fs.realpathSync(path.dirname(identityPath)) === fs.realpathSync(path.dirname(source))) {
    throw new Error('Recovery identity must not be stored in the encrypted backup directory.');
  }
  const directory = fs.realpathSync(path.dirname(path.resolve(target)));
  const partial = path.join(directory, `.propinet-sqlite-decrypt-${crypto.randomBytes(16).toString('hex')}.partial`);
  let descriptor;
  let ownsPartial = false;
  try {
    descriptor = fs.openSync(partial, 'wx', 0o600);
    ownsPartial = true;
    await new Promise((resolve, reject) => {
      const child = spawn('age', ['--decrypt', '-i', identityPath, source], {
        stdio: ['ignore', descriptor, 'ignore'], shell: false
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      child.once('error', error => {
        clearTimeout(timer);
        reject(new Error(`Could not start age (${error.code || error.name}).`));
      });
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(`Decryption failed (${signal || `exit ${code}`}).`));
        else resolve();
      });
    });
    fs.closeSync(descriptor);
    descriptor = undefined;
    if (await sha256(source) !== encryptedChecksum.toLowerCase()) {
      throw new Error('Encrypted backup changed during decryption.');
    }
    return await restoreBackup({ backup: partial, target, checksum: backupChecksum });
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (ownsPartial) fs.unlinkSync(partial);
  }
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log('Usage: node scripts/restore-encrypted-sqlite.js --encrypted <file> --identity <private-key-file> --target <absent-database> --encrypted-sha256 <hash> --backup-sha256 <hash>');
    return;
  }
  const values = {};
  const allowed = ['--encrypted', '--identity', '--target', '--encrypted-sha256', '--backup-sha256'];
  for (let i = 0; i < args.length; i += 2) {
    if (!allowed.includes(args[i]) || values[args[i]] || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('Each recovery option must be supplied exactly once.');
    }
    values[args[i]] = args[i + 1];
  }
  const result = await restoreEncrypted({
    encrypted: values['--encrypted'], identity: values['--identity'], target: values['--target'],
    encryptedChecksum: values['--encrypted-sha256'], backupChecksum: values['--backup-sha256']
  });
  console.log(`Restored and verified: ${result.path}`);
  console.log(`SHA-256: ${result.checksum}`);
};

if (require.main === module) {
  main().catch(error => {
    console.error(`Encrypted restore failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { restoreEncrypted };
