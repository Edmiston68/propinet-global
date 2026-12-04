#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { acquireBackupJobLock, verifyDatabase } = require('./backup-sqlite');

class RetentionError extends Error {}

const pruneBackups = ({ directory, sourceName, keep, apply = false }) => {
  if (!Number.isSafeInteger(keep) || keep < 2) throw new RetentionError('Keep must be an integer of at least 2.');
  if (!sourceName || path.basename(sourceName) !== sourceName || /[^A-Za-z0-9._-]/.test(sourceName)) {
    throw new RetentionError('Source name must be a sanitized database filename.');
  }
  const dir = fs.realpathSync(directory);
  const release = apply ? acquireBackupJobLock(dir) : null;
  try {
    const prefix = `${sourceName}.backup-`;
    const names = fs.readdirSync(dir).filter(name =>
      name.startsWith(prefix)
      && /^\d{8}T\d{9}Z-\d+-[a-f0-9]{6}\.sqlite$/.test(name.slice(prefix.length))
    ).sort().reverse();
    for (const name of names) {
      const stat = fs.lstatSync(path.join(dir, name));
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new RetentionError('A matching backup is not a regular file; nothing was pruned.');
      }
    }
    const retained = names.slice(0, keep);
    const candidates = names.slice(keep);
    if (apply && candidates.length) {
      for (const name of names) {
        const file = path.join(dir, name);
        for (const suffix of ['-wal', '-shm', '-journal']) {
          try {
            fs.lstatSync(`${file}${suffix}`);
            throw new RetentionError('A matching backup has SQLite sidecars; nothing was pruned.');
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
        }
      }
      for (const name of retained) verifyDatabase(path.join(dir, name));
      for (const name of candidates) fs.unlinkSync(path.join(dir, name));
    }
    return { retained, candidates, applied: apply };
  } finally {
    if (release) release();
  }
};

const main = () => {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log('Usage: node scripts/prune-sqlite-backups.js --dir <directory> --source-name <filename> --keep <count> [--apply]');
    return;
  }
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--apply' && !options[arg]) options[arg] = true;
    else if (['--dir', '--source-name', '--keep'].includes(arg) && !options[arg] && args[i + 1] && !args[i + 1].startsWith('--')) {
      options[arg] = args[++i];
    } else throw new RetentionError('Invalid or repeated retention option.');
  }
  if (!options['--dir'] || !options['--source-name'] || !/^[1-9]\d*$/.test(options['--keep'] || '')) {
    throw new RetentionError('Expected --dir, --source-name and --keep.');
  }
  const result = pruneBackups({
    directory: options['--dir'], sourceName: options['--source-name'],
    keep: Number(options['--keep']), apply: Boolean(options['--apply'])
  });
  console.log(result.applied ? 'Retention applied.' : 'Dry run; no files deleted.');
  console.log(`Retained: ${result.retained.length}`);
  for (const name of result.candidates) console.log(`${result.applied ? 'Deleted' : 'Would delete'}: ${name}`);
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof RetentionError ? error.message : `Retention failed (${error.code || error.name || 'error'}); some files may already have been deleted.`);
    process.exitCode = 1;
  }
}

module.exports = { RetentionError, pruneBackups };
