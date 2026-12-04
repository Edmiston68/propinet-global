#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { verifyDatabase, sha256 } = require('./backup-sqlite');

const checkBackup = async ({ file, maxAgeHours }) => {
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) throw new Error('max-age-hours must be a positive number.');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Backup must be a regular file, not a link.');
  const age = Date.now() - Math.floor(stat.mtimeMs);
  if (age < 0 || age > maxAgeHours * 3600000) throw new Error('Backup is stale or has a future modification time.');
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      fs.lstatSync(`${file}${suffix}`);
      throw new Error('Backup has SQLite sidecars.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  verifyDatabase(file);
  return { path: path.resolve(file), checksum: await sha256(file), modified: stat.mtime.toISOString() };
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log('Usage: node scripts/check-sqlite-backup.js --backup <file> --max-age-hours <hours>');
    return;
  }
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--backup', '--max-age-hours'].includes(args[i]) || options[args[i]] || !args[i + 1] || args[i + 1].startsWith('--')) {
      throw new Error('Expected --backup and --max-age-hours, each once.');
    }
    options[args[i]] = args[i + 1];
  }
  if (!options['--backup'] || !options['--max-age-hours']) throw new Error('Expected --backup and --max-age-hours.');
  const result = await checkBackup({ file: options['--backup'], maxAgeHours: Number(options['--max-age-hours']) });
  console.log(`Backup OK: ${result.path}`);
  console.log(`Modified: ${result.modified}`);
  console.log(`SHA-256: ${result.checksum}`);
};

if (require.main === module) {
  main().catch(error => {
    console.error(`Backup check failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { checkBackup };
