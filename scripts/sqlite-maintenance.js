#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { restoreBackup } = require('./restore-sqlite');
const { verifyDatabase, sha256 } = require('./backup-sqlite');

const markerText = 'propinet sqlite maintenance v1\n';
const exists = file => {
  try { fs.lstatSync(file); return true; } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
};
const targetPath = target => {
  const absolute = path.resolve(target);
  return path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute));
};
const assertMarker = target => {
  const marker = `${target}.maintenance-lock`;
  const stat = fs.lstatSync(marker);
  if (!stat.isFile() || stat.isSymbolicLink() || fs.readFileSync(marker, 'utf8') !== markerText) {
    throw new Error('Valid maintenance marker required.');
  }
};
const assertSingleFile = file => {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error('Database must be a regular file without hard links.');
  }
};
const enter = target => {
  const file = targetPath(target);
  const marker = `${file}.maintenance-lock`;
  const fd = fs.openSync(marker, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, markerText);
    assertSingleFile(file);
    if (exists(`${file}.instance-lock`)) throw new Error('Application instance lock exists; stop all database users first.');
    const database = new Database(file, { fileMustExist: true, timeout: 1000 });
    try {
      database.exec('BEGIN EXCLUSIVE');
      database.exec('ROLLBACK');
    } finally {
      database.close();
    }
  } catch (error) {
    fs.closeSync(fd);
    fs.unlinkSync(marker);
    throw error;
  }
  fs.closeSync(fd);
  return file;
};
const operation = async (target, action) => {
  const file = targetPath(target);
  const op = `${file}.maintenance-operation`;
  const fd = fs.openSync(op, 'wx', 0o600);
  try {
    assertMarker(file);
    if (exists(`${file}.instance-lock`)) throw new Error('Application instance lock exists; stop all database users first.');
    return await action(file);
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(op);
  }
};
const restore = (target, backup, checksum) => operation(target, async file => {
  if (!/^[a-fA-F0-9]{64}$/.test(checksum || '')) throw new Error('A recorded SHA-256 checksum is required.');
  if (exists(`${file}.maintenance-incomplete`)) {
    throw new Error('An incomplete maintenance restore requires operator recovery before retrying.');
  }
  assertSingleFile(file);
  const candidate = path.join(path.dirname(file), `.propinet-maintenance-${crypto.randomBytes(16).toString('hex')}.sqlite`);
  const prepared = await restoreBackup({ backup, target: candidate, checksum });
  let old;
  const incomplete = `${file}.maintenance-incomplete`;
  try {
    old = new Database(file, { fileMustExist: true, timeout: 1000 });
    old.exec('BEGIN EXCLUSIVE');
    old.exec('ROLLBACK');
    old.close();
    old = undefined;
    const preserved = path.join(path.dirname(file), `.propinet-preserved-${crypto.randomBytes(16).toString('hex')}`);
    fs.mkdirSync(preserved, { mode: 0o700 });
    const incompleteFd = fs.openSync(incomplete, 'wx', 0o600);
    try {
      fs.writeFileSync(incompleteFd, `${preserved}\n`);
    } finally {
      fs.closeSync(incompleteFd);
    }
    for (const suffix of ['-wal', '-shm', '-journal', '']) {
      if (exists(`${file}${suffix}`)) fs.renameSync(`${file}${suffix}`, path.join(preserved, `${path.basename(file)}${suffix}`));
    }
    fs.linkSync(prepared.path, file);
    if (await sha256(file) !== checksum.toLowerCase()) throw new Error('Activated database checksum mismatch.');
    verifyDatabase(file);
    fs.unlinkSync(candidate);
    fs.unlinkSync(incomplete);
    return { path: file, preserved, checksum: prepared.checksum };
  } finally {
    if (old?.open) old.close();
    if (exists(candidate)) fs.unlinkSync(candidate);
  }
});
const leave = target => operation(target, async file => {
  if (exists(`${file}.maintenance-incomplete`)) {
    throw new Error('An incomplete maintenance restore requires operator recovery before leaving maintenance.');
  }
  assertSingleFile(file);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (exists(`${file}${suffix}`)) throw new Error('Database sidecars exist; inspect before leaving maintenance.');
  }
  verifyDatabase(file);
  fs.unlinkSync(`${file}.maintenance-lock`);
});
const main = async () => {
  const [action, ...args] = process.argv.slice(2);
  if (action === '--help' || action === '-h') {
    console.log('Usage: node scripts/sqlite-maintenance.js enter <database> | restore <database> <backup> <sha256> | leave <database>');
    return;
  }
  if (action === 'enter' && args.length === 1) console.log(`Maintenance enabled: ${enter(args[0])}`);
  else if (action === 'restore' && args.length === 3) console.log(JSON.stringify(await restore(...args)));
  else if (action === 'leave' && args.length === 1) { await leave(args[0]); console.log('Maintenance disabled.'); }
  else throw new Error('Invalid maintenance arguments; use --help.');
};
if (require.main === module) {
  main().catch(error => { console.error(`Maintenance failed: ${error.message}`); process.exitCode = 1; });
}
module.exports = { enter, restore, leave };
