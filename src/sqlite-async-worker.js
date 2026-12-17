const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const Database = require('better-sqlite3');

let database;
let corrupted = false;

const secureDatabaseFiles = () => {
  if (!workerData.production || workerData.filename === ':memory:') return;
  for (const filename of [
    workerData.filename,
    `${workerData.filename}-wal`,
    `${workerData.filename}-shm`,
    `${workerData.filename}-journal`
  ]) {
    try {
      const file = fs.lstatSync(filename);
      if (
        file.isSymbolicLink()
        || (typeof process.getuid === 'function' && file.uid !== process.getuid())
      ) {
        throw new Error('SQLite database files must be owned by the API service user and must not be symbolic links.');
      }
      fs.chmodSync(filename, 0o600);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
};

const executeQuery = ({ sql, parameters }) => {
  if (typeof sql !== 'string' || !sql.trim()) {
    const error = new TypeError('SQL query must be a non-empty string.');
    error.code = 'INVALID_SQL';
    throw error;
  }
  if (!Array.isArray(parameters)) {
    const error = new TypeError('SQL query parameters must be an array.');
    error.code = 'INVALID_PARAMETERS';
    throw error;
  }

  const statement = database.prepare(sql);
  const command = sql.trim().match(/^[a-z]+/i)?.[0]?.toUpperCase() || 'UNKNOWN';
  if (statement.reader) {
    const rows = statement.all(...parameters);
    return { rows, rowCount: rows.length, command };
  }

  const result = statement.run(...parameters);
  return {
    rows: [],
    rowCount: result.changes,
    command,
    insertId: command === 'INSERT' ? Number(result.lastInsertRowid) : null
  };
};

const safeCode = error => {
  const code = String(error?.code || '');
  return /^[A-Z0-9][A-Z0-9_]{0,31}$/.test(code) ? code : undefined;
};

parentPort.on('message', ({ id, operation, payload = {} }) => {
  try {
    let result;
    if (corrupted && operation !== 'close') {
      const error = new Error('SQLite database is unavailable.');
      error.code = 'SQLITE_CORRUPT';
      throw error;
    }
    switch (operation) {
      case 'initialize':
        if (workerData.filename !== ':memory:') {
          fs.mkdirSync(path.dirname(workerData.filename), { recursive: true });
        }
        database = new Database(workerData.filename);
        if (workerData.filename !== ':memory:') database.pragma('journal_mode = WAL');
        database.pragma('foreign_keys = ON');
        secureDatabaseFiles();
        result = true;
        break;
      case 'query':
        result = executeQuery(payload);
        break;
      case 'exec':
        if (typeof payload.sql !== 'string' || !payload.sql.trim()) {
          const error = new TypeError('SQL query must be a non-empty string.');
          error.code = 'INVALID_SQL';
          throw error;
        }
        database.exec(payload.sql);
        result = true;
        break;
      case 'begin':
        database.exec('BEGIN');
        result = true;
        break;
      case 'commit':
        database.exec('COMMIT');
        result = true;
        break;
      case 'rollback':
        database.exec('ROLLBACK');
        result = true;
        break;
      case 'close':
        if (database?.open) database.close();
        result = true;
        break;
      default:
        throw new Error('Unsupported SQLite worker operation.');
    }
    secureDatabaseFiles();
    parentPort.postMessage({ id, result });
  } catch (error) {
    const code = safeCode(error);
    if (code === 'SQLITE_CORRUPT' || code?.startsWith('SQLITE_CORRUPT_')) corrupted = true;
    parentPort.postMessage({ id, error: { code } });
  }
});
