const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { DatabaseError } = require('./database-errors');
const { applyDatabaseContract } = require('./database-contract');
const acquireSqliteInstanceLock = require('./sqlite-instance-lock');

const combineErrors = (errors, message, outcomeUnknown = false) => {
  const error = new AggregateError(errors, message);
  error.outcomeUnknown = outcomeUnknown || errors.some(item => item?.outcomeUnknown === true);
  return error;
};

class AsyncMutex {
  constructor() {
    this.tail = Promise.resolve();
  }

  async acquire() {
    const previous = this.tail;
    let release;
    this.tail = new Promise(resolve => {
      release = resolve;
    });
    await previous;
    return release;
  }
}

class AsyncSqliteDatabase {
  constructor(filename, { WorkerClass = Worker, production = false } = {}) {
    if (typeof filename !== 'string' || !filename.trim()) {
      throw new TypeError('SQLite database path must be a non-empty string.');
    }
    this.filename = filename;
    this.dialect = 'sqlite';
    this.WorkerClass = WorkerClass;
    this.production = production;
    this.worker = null;
    this.workerFailed = false;
    this.pending = new Map();
    this.nextRequestId = 1;
    this.mutex = new AsyncMutex();
    this.initialized = false;
    this.ready = false;
    this.closing = false;
    this.closed = false;
    this.initializePromise = null;
    this.closePromise = null;
    this.workerCleanup = null;
    this.instanceLock = null;
  }

  initialize() {
    if (this.initializePromise) return this.initializePromise;
    if (this.closing || this.closed) {
      return Promise.reject(new DatabaseError('Database is closed.'));
    }

    try {
      if (this.filename !== ':memory:') {
        this.instanceLock = acquireSqliteInstanceLock(this.filename, {
          production: this.production
        });
      }
      this.worker = new this.WorkerClass(path.join(__dirname, 'sqlite-async-worker.js'), {
        workerData: {
          filename: this.instanceLock?.path || this.filename,
          production: this.production
        }
      });
    } catch (error) {
      this.instanceLock?.release();
      this.instanceLock = null;
      if (error.code === 'SQLITE_INVALID_PATH') {
        return Promise.reject(new DatabaseError('SQLite database operation failed.'));
      }
      return Promise.reject(error);
    }
    this.worker.on('message', message => this.handleMessage(message));
    this.worker.on('error', () => this.failWorker());
    this.worker.on('exit', () => {
      if (!this.closed) this.failWorker();
    });
    this.initializePromise = this.request('initialize').then(() => {
      if (this.workerFailed) throw new DatabaseError('SQLite database worker failed.');
      this.initialized = true;
      this.ready = true;
    }).catch(async error => {
      this.ready = false;
      try {
        await this.close();
      } catch (closeError) {
        throw combineErrors([error, closeError], 'SQLite initialization and cleanup failed.');
      }
      throw error;
    });
    return this.initializePromise;
  }

  handleMessage({ id, result, error }) {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if (error) {
      const corrupted = typeof error.code === 'string'
        && (error.code === 'SQLITE_CORRUPT' || error.code.startsWith('SQLITE_CORRUPT_'));
      if (corrupted) {
        this.terminateFailedWorker();
      }
      pending.reject(new DatabaseError('SQLite database operation failed.', {
        code: error.code,
        outcomeUnknown: corrupted && pending.operation === 'commit'
      }));
      return;
    }
    pending.resolve(result);
  }

  failWorker() {
    this.workerFailed = true;
    this.ready = false;
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      pending.reject(new DatabaseError('SQLite database worker failed.', {
        outcomeUnknown: pending.operation === 'commit'
      }));
    }
  }

  terminateFailedWorker() {
    if (!this.workerCleanup) {
      this.workerCleanup = Promise.resolve()
        .then(() => this.worker.terminate())
        .catch(() => {
          throw new DatabaseError('SQLite worker cleanup failed.');
        });
      this.failWorker();
    }
    return this.workerCleanup;
  }

  request(operation, payload) {
    if (!this.worker || this.closed || this.workerFailed
      || (this.initialized && !this.ready && operation !== 'close')) {
      return Promise.reject(new DatabaseError('SQLite database is unavailable.'));
    }
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, operation });
      try {
        this.worker.postMessage({ id, operation, payload });
      } catch {
        this.pending.delete(id);
        this.terminateFailedWorker();
        reject(new DatabaseError('SQLite database request failed.'));
      }
    }).catch(async error => {
      if (this.workerCleanup) {
        try {
          await this.workerCleanup;
        } catch (cleanupError) {
          throw combineErrors([error, cleanupError], 'SQLite operation and worker cleanup failed.');
        }
      }
      throw error;
    });
  }

  assertInitialized() {
    if (!this.initialized || !this.ready || this.closing || this.closed) {
      throw new DatabaseError('SQLite database is not available.');
    }
  }

  async query(sql, parameters = []) {
    this.assertInitialized();
    const release = await this.mutex.acquire();
    try {
      this.assertInitialized();
      return await this.request('query', { sql, parameters });
    } finally {
      release();
    }
  }

  async execScript(sql) {
    this.assertInitialized();
    const release = await this.mutex.acquire();
    try {
      this.assertInitialized();
      return await this.request('exec', { sql });
    } finally {
      release();
    }
  }

  async transaction(callback) {
    this.assertInitialized();
    if (typeof callback !== 'function') {
      throw new TypeError('Database transaction requires a callback.');
    }
    const release = await this.mutex.acquire();
    let started = false;
    try {
      this.assertInitialized();
      await this.request('begin');
      started = true;
      const transaction = applyDatabaseContract({
        dialect: this.dialect,
        execScript: sql => this.request('exec', { sql }),
        query: (sql, parameters = []) => {
          if (typeof sql !== 'string' || !sql.trim()) {
            return Promise.reject(new TypeError('SQL query must be a non-empty string.'));
          }
          if (!Array.isArray(parameters)) {
            return Promise.reject(new TypeError('SQL query parameters must be an array.'));
          }
          return this.request('query', { sql, parameters });
        }
      });
      const result = await callback(transaction);
      try {
        await this.request('commit');
      } catch (error) {
        if (error.outcomeUnknown) {
          this.ready = false;
          if (error instanceof AggregateError) throw error;
          const outcomeError = new DatabaseError('SQLite transaction outcome is unknown.', {
            code: error.code,
            outcomeUnknown: true
          });
          outcomeError.cause = error;
          throw outcomeError;
        }
        throw error;
      }
      started = false;
      return result;
    } catch (error) {
      if (started && this.worker && this.ready) {
        try {
          await this.request('rollback');
        } catch (rollbackError) {
          const errors = [error, rollbackError];
          try {
            await this.terminateFailedWorker();
          } catch (cleanupError) {
            if (!(rollbackError instanceof AggregateError && rollbackError.errors.includes(cleanupError))) {
              errors.push(cleanupError);
            }
          }
          throw combineErrors(errors, 'SQLite transaction rollback failed; outcome may be unknown.', true);
        }
      } else if (started && this.workerCleanup) {
        try {
          await this.workerCleanup;
        } catch (cleanupError) {
          if (!(error instanceof AggregateError && error.errors.includes(cleanupError))) {
            throw combineErrors([error, cleanupError], 'SQLite transaction and worker cleanup failed.');
          }
        }
      }
      throw error;
    } finally {
      release();
    }
  }

  isReady() {
    return this.initialized && this.ready && !this.closing && !this.closed;
  }

  close() {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = (async () => {
      const release = await this.mutex.acquire();
      let workerStopped = !this.worker;
      try {
        if (this.worker && !this.closed && !this.workerFailed) {
          try {
            await this.request('close');
          } finally {
            this.closed = true;
            this.ready = false;
            await (this.workerCleanup || this.worker.terminate());
            workerStopped = true;
          }
        } else if (this.worker && !this.closed) {
          this.closed = true;
          this.ready = false;
          await (this.workerCleanup || this.worker.terminate());
          workerStopped = true;
        }
      } catch {
        this.closed = true;
        this.ready = false;
        throw new DatabaseError('SQLite database shutdown failed.');
      } finally {
        if (workerStopped) {
          this.instanceLock?.release();
          this.instanceLock = null;
        }
        release();
      }
    })();
    return this.closePromise;
  }
}

applyDatabaseContract(AsyncSqliteDatabase.prototype);

module.exports = AsyncSqliteDatabase;
