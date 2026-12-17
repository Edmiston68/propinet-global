const fs = require('node:fs');
const path = require('node:path');

const hasWritableMount = (mountInfo, mountPath) => mountInfo.split('\n').some(line => {
  const fields = line.split(' ');
  if (fields.length < 6) return false;
  const decoded = fields[4].replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
  return decoded === mountPath && fields[5].split(',').includes('rw');
});

const validateSqliteMount = (environment = process.env) => {
  const mountPath = environment.REQUIRED_SQLITE_MOUNT_PATH;
  if (mountPath === undefined) return;
  if (!mountPath || !path.isAbsolute(mountPath) || path.resolve(mountPath) !== mountPath || mountPath === '/') {
    throw new Error('REQUIRED_SQLITE_MOUNT_PATH must be a normalized absolute directory other than root.');
  }
  const database = environment.DATABASE_PATH;
  if (environment.DATABASE_BACKEND !== 'sqlite' || !database || !path.isAbsolute(database)
    || path.dirname(path.resolve(database)) !== mountPath) {
    throw new Error('SQLite database must be directly inside the required mount.');
  }
  if (process.platform !== 'linux') throw new Error('Required SQLite mount verification needs Linux.');
  const directory = fs.lstatSync(mountPath);
  if (!directory.isDirectory() || directory.isSymbolicLink() || fs.realpathSync(mountPath) !== mountPath) {
    throw new Error('Required SQLite mount must be a real directory without symbolic links.');
  }
  if (!hasWritableMount(fs.readFileSync('/proc/self/mountinfo', 'utf8'), mountPath)) {
    throw new Error('Required SQLite mount is missing or not writable.');
  }
  try {
    if (fs.lstatSync(database).isSymbolicLink()) throw new Error('SQLite database cannot be a symbolic link.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
};

module.exports = { hasWritableMount, validateSqliteMount };
