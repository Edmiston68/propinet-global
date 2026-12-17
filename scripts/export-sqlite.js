#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { sha256, verifyDatabase } = require('./backup-sqlite');

class ExportError extends Error {}

const assertAgeHeader = file => {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(22);
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length || header.toString() !== 'age-encryption.org/v1\n') {
      throw new ExportError('File is not an age encrypted backup.');
    }
  } finally {
    fs.closeSync(fd);
  }
};

const exportBackup = async ({ backup, destination, recipient, timeoutMs = 120000 }) => {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
    throw new ExportError('Encryption timeout must be a positive integer.');
  }
  if (typeof recipient !== 'string' || !recipient.startsWith('age1') || /\s/.test(recipient)) {
    throw new ExportError('An age public recipient is required.');
  }
  const source = path.resolve(backup);
  const target = path.resolve(destination);
  const sourceStat = fs.lstatSync(source);
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw new ExportError('The backup must be a regular file, not a link.');
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      fs.lstatSync(`${source}${suffix}`);
      throw new ExportError('The backup has SQLite sidecars; use a self-contained backup.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  verifyDatabase(source);
  const sourceChecksum = await sha256(source);
  const directory = fs.realpathSync(path.dirname(target));
  const partial = path.join(directory, `.propinet-encrypted-export-${crypto.randomBytes(16).toString('hex')}.partial`);
  let descriptor;
  let ownsPartial = false;
  try {
    descriptor = fs.openSync(partial, 'wx', 0o600);
    ownsPartial = true;
    await new Promise((resolve, reject) => {
      const child = spawn('age', ['-r', recipient, source], {
        stdio: ['ignore', descriptor, 'ignore'],
        shell: false
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
      child.once('error', error => {
        clearTimeout(timer);
        reject(new ExportError(`Could not start age (${error.code || error.name}).`));
      });
      child.once('close', (code, signal) => {
        clearTimeout(timer);
        if (code !== 0) reject(new ExportError(`Encryption failed (${signal || `exit ${code}`}).`));
        else resolve();
      });
    });
    fs.closeSync(descriptor);
    descriptor = undefined;
    assertAgeHeader(partial);
    if (await sha256(source) !== sourceChecksum) throw new ExportError('The backup changed during encryption.');
    const checksum = await sha256(partial);
    fs.linkSync(partial, target);
    return { path: target, checksum, sourceChecksum, bytes: fs.statSync(target).size };
  } catch (error) {
    if (error.code === 'EEXIST') throw new ExportError('The encrypted destination already exists; nothing was overwritten.');
    if (error instanceof ExportError) throw error;
    throw new ExportError(`Encrypted export failed (${error.code || error.name || 'error'}).`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (ownsPartial) {
      try {
        fs.unlinkSync(partial);
      } catch (error) {
        if (error.code !== 'ENOENT') throw new ExportError(`Could not remove encrypted partial file (${error.code}).`);
      }
    }
  }
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log('Usage: node scripts/export-sqlite.js --backup <file> --output <new-file> --recipient <age-public-key>');
    return;
  }
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--backup', '--output', '--recipient'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('--') || options[args[i]]) {
      throw new ExportError('Expected --backup, --output and --recipient, each once.');
    }
    options[args[i]] = args[i + 1];
  }
  if (!options['--backup'] || !options['--output'] || !options['--recipient']) {
    throw new ExportError('Expected --backup, --output and --recipient, each once.');
  }
  const result = await exportBackup({
    backup: options['--backup'], destination: options['--output'], recipient: options['--recipient']
  });
  console.log(`Encrypted export: ${result.path}`);
  console.log(`Size: ${result.bytes} bytes`);
  console.log(`Backup SHA-256: ${result.sourceChecksum}`);
  console.log(`Encrypted SHA-256: ${result.checksum}`);
};

if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof ExportError ? error.message : `Encrypted export failed (${error.code || error.name || 'error'}).`);
    process.exitCode = 1;
  });
}

module.exports = { ExportError, exportBackup, assertAgeHeader };
