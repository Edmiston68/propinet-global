const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const userId = typeof process.getuid === 'function' ? process.getuid() : 'user';
const identityLockDirectory = path.join(
  os.tmpdir(),
  `propinet-global-sqlite-locks-${userId}`
);
const heldLocks = new Map();

const assertPrivatePath = (filePath, type) => {
  const file = fs.lstatSync(filePath);
  if (file.isSymbolicLink() || typeof process.getuid === 'function' && file.uid !== process.getuid()) {
    throw new Error(`SQLite ${type} must be owned by the API service user and must not be a symbolic link.`);
  }
};

const ensureIdentityLockDirectory = () => {
  fs.mkdirSync(identityLockDirectory, { recursive: true, mode: 0o700 });
  const directory = fs.lstatSync(identityLockDirectory);
  if (
    !directory.isDirectory()
    || directory.isSymbolicLink()
    || (typeof process.getuid === 'function' && directory.uid !== process.getuid())
    || (directory.mode & 0o077) !== 0
  ) {
    throw new Error('SQLite instance lock directory is not private and owned by this user.');
  }
};

const canonicalizeDatabasePath = (databasePath, { production = false } = {}) => {
  const absolutePath = path.resolve(databasePath);
  const absoluteParentPath = path.dirname(absolutePath);
  fs.mkdirSync(absoluteParentPath, { recursive: true, mode: production ? 0o700 : 0o777 });
  const parentPath = fs.realpathSync(absoluteParentPath);
  if (production) {
    assertPrivatePath(parentPath, 'data directory');
    fs.chmodSync(parentPath, 0o700);
  }
  const candidatePath = path.join(parentPath, path.basename(absolutePath));
  let canonicalPath;

  try {
    canonicalPath = fs.realpathSync(candidatePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;

    try {
      if (fs.lstatSync(candidatePath).isSymbolicLink()) {
        throw new Error('SQLite database path cannot be a dangling symbolic link.');
      }
    } catch (linkError) {
      if (linkError.code !== 'ENOENT') throw linkError;
    }

    let descriptor;
    try {
      descriptor = fs.openSync(candidatePath, 'wx', production ? 0o600 : 0o666);
    } catch (createError) {
      if (createError.code !== 'EEXIST') throw createError;
      canonicalPath = fs.realpathSync(candidatePath);
    }
    if (descriptor !== undefined) {
      fs.closeSync(descriptor);
      canonicalPath = candidatePath;
    }
  }

  const database = fs.statSync(canonicalPath, { bigint: true });
  if (!database.isFile()) {
    const error = new Error('SQLite database path must resolve to a regular file.');
    error.code = 'SQLITE_INVALID_PATH';
    throw error;
  }
  if (production) {
    assertPrivatePath(canonicalPath, 'database file');
    fs.chmodSync(canonicalPath, 0o600);
  }
  return {
    path: canonicalPath,
    identity: `${database.dev}-${database.ino}`
  };
};

const createLock = (lockPath, contents) => {
  let descriptor;
  let descriptorIdentity;
  try {
    descriptor = fs.openSync(lockPath, 'wx', 0o600);
    descriptorIdentity = fs.fstatSync(descriptor, { bigint: true });
    fs.writeFileSync(descriptor, contents);
    fs.closeSync(descriptor);
    descriptor = undefined;
  } catch (error) {
    const cleanupErrors = [];
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch (closeError) {
        cleanupErrors.push(closeError);
      }
    }
    if (descriptorIdentity) {
      try {
        const pathIdentity = fs.lstatSync(lockPath, { bigint: true });
        if (
          pathIdentity.dev === descriptorIdentity.dev
          && pathIdentity.ino === descriptorIdentity.ino
        ) {
          fs.unlinkSync(lockPath);
        }
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') cleanupErrors.push(cleanupError);
      }
    }
    if (cleanupErrors.length) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        'Could not create or clean up the SQLite instance lock.'
      );
    }
    throw error;
  }
};

const releaseLock = (lockPath, contents) => {
  try {
    if (fs.readFileSync(lockPath, 'utf8') === contents) {
      fs.unlinkSync(lockPath);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('Could not release SQLite instance lock.', error.code || error.message);
    }
  }
};

const acquireSqliteInstanceLock = (databasePath, options = {}) => {
  if (typeof databasePath !== 'string' || !databasePath || databasePath === ':memory:') {
    throw new TypeError('SQLite instance lock requires a file database path.');
  }

  const database = canonicalizeDatabasePath(databasePath, options);
  const held = heldLocks.get(database.identity);
  if (held) {
    // Connections in one process share the original path and its WAL files.
    const current = fs.statSync(held.path, { bigint: true });
    if (`${current.dev}-${current.ino}` !== held.identity) {
      throw new Error('SQLite database path changed while its instance lock was held.');
    }
    held.references += 1;
    return makeLease(held);
  }
  ensureIdentityLockDirectory();

  const locks = [
    `${database.path}.instance-lock`,
    path.join(identityLockDirectory, `${database.identity}.instance-lock`)
  ];
  const contents = `${process.pid}:${crypto.randomUUID()}\n`;
  const acquiredLocks = [];

  try {
    for (const lockPath of locks) {
      createLock(lockPath, contents);
      acquiredLocks.push(lockPath);
    }
    const current = fs.statSync(database.path, { bigint: true });
    if (`${current.dev}-${current.ino}` !== database.identity) {
      throw new Error('SQLite database path changed while acquiring its instance lock.');
    }
  } catch (error) {
    for (const lockPath of acquiredLocks) releaseLock(lockPath, contents);
    if (error.code === 'EEXIST') {
      throw new Error(
        'SQLite supports one API process per database; an instance lock already exists.'
      );
    }
    throw error;
  }

  const owner = {
    identity: database.identity,
    path: database.path,
    references: 1
  };
  owner.onExit = () => {
    for (const lockPath of acquiredLocks) releaseLock(lockPath, contents);
  };
  heldLocks.set(database.identity, owner);
  process.once('exit', owner.onExit);
  return makeLease(owner);
};

const secureDatabaseFiles = (databasePath, options = {}) => {
  if (!options.production || databasePath === ':memory:') return;
  for (const filename of [
    databasePath,
    `${databasePath}-wal`,
    `${databasePath}-shm`,
    `${databasePath}-journal`
  ]) {
    try {
      assertPrivatePath(filename, 'database file');
      fs.chmodSync(filename, 0o600);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
};

const makeLease = owner => {
  let released = false;
  return {
    path: owner.path,
    release() {
      if (released) return;
      released = true;
      owner.references -= 1;
      if (owner.references === 0) {
        heldLocks.delete(owner.identity);
        process.removeListener('exit', owner.onExit);
        owner.onExit();
      }
    }
  };
};

module.exports = acquireSqliteInstanceLock;
module.exports.secureDatabaseFiles = secureDatabaseFiles;
