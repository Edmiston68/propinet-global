const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');
const { Pool } = require('pg');
const { DatabaseError } = require('./database-errors');
const { applyDatabaseContract } = require('./database-contract');

const DEFAULTS = {
  max: 10,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
  statementTimeoutMillis: 25000
};

const LIMITS = {
  max: { min: 1, max: 50 },
  connectionTimeoutMillis: { min: 1000, max: 30000 },
  idleTimeoutMillis: { min: 1000, max: 300000 },
  statementTimeoutMillis: { min: 1000, max: 120000 }
};

const safeErrorCode = (error) => {
  const code = String(error?.code || '');
  return /^[A-Z0-9][A-Z0-9_]{0,31}$/.test(code) ? code : undefined;
};

const isConnectionError = (error) => {
  const code = safeErrorCode(error);
  return !code || code.startsWith('08') || [
    '57P01',
    '57P02',
    '57P03',
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'EPIPE'
  ].includes(code);
};

class PostgresDatabaseError extends DatabaseError {
  constructor(message, error, { outcomeUnknown = false } = {}) {
    super(message, {
      code: safeErrorCode(error),
      outcomeUnknown
    });
    this.name = 'PostgresDatabaseError';
  }
}

const parseIntegerSetting = (environment, name, defaults, limits) => {
  const rawValue = environment[name];
  if (rawValue === undefined || rawValue === '') return defaults;
  if (typeof rawValue !== 'string' || !/^\d+$/.test(rawValue)) {
    throw new Error(`${name} must be a decimal integer.`);
  }
  const value = Number(rawValue);
  if (!Number.isSafeInteger(value) || value < limits.min || value > limits.max) {
    throw new Error(`${name} must be between ${limits.min} and ${limits.max}.`);
  }
  return value;
};

const buildPostgresConfig = (environment = process.env) => {
  if (environment.NODE_ENV !== 'production') {
    throw new Error('The production PostgreSQL adapter requires NODE_ENV=production.');
  }

  const connectionString = environment.DATABASE_URL;
  if (typeof connectionString !== 'string' || !connectionString.trim()) {
    throw new Error('Production PostgreSQL requires DATABASE_URL in the API server environment.');
  }

  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  if (
    !['postgres:', 'postgresql:'].includes(url.protocol)
    || !url.hostname
    || !url.pathname
    || url.pathname === '/'
    || !url.username
    || !url.password
    || url.hash
  ) {
    throw new Error('DATABASE_URL must include PostgreSQL protocol, host, database, and credentials.');
  }

  const sslModes = [...url.searchParams.entries()]
    .filter(([key]) => key.toLowerCase() === 'sslmode')
    .map(([, mode]) => mode);
  if (sslModes.length > 1 || sslModes.some(mode => !['require', 'verify-ca', 'verify-full'].includes(mode))) {
    throw new Error('DATABASE_URL must not disable TLS or enable TLS fallback modes.');
  }
  for (const key of url.searchParams.keys()) {
    if (/^ssl/i.test(key) && key !== 'sslmode') {
      throw new Error('Configure TLS certificates with DATABASE_SSL_CA, not DATABASE_URL SSL parameters.');
    }
    if (['user', 'username', 'password', 'host', 'port', 'database', 'dbname'].includes(key.toLowerCase())) {
      throw new Error('DATABASE_URL must specify connection identity and target in its authority and database path.');
    }
  }
  url.searchParams.delete('sslmode');

  const ssl = { rejectUnauthorized: true };
  if (environment.DATABASE_SSL_CA) {
    if (typeof environment.DATABASE_SSL_CA !== 'string') {
      throw new Error('DATABASE_SSL_CA must contain a PEM-encoded certificate authority.');
    }
    try {
      const certificates = environment.DATABASE_SSL_CA.match(
        /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g
      ) || [];
      const remaining = environment.DATABASE_SSL_CA.replace(
        /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,
        ''
      );
      if (!certificates.length || remaining.trim()) {
        throw new Error('Invalid certificate bundle.');
      }
      certificates.forEach(certificate => new X509Certificate(certificate));
      tls.createSecureContext({ ca: environment.DATABASE_SSL_CA });
    } catch {
      throw new Error('DATABASE_SSL_CA must contain a valid PEM-encoded certificate authority.');
    }
    ssl.ca = environment.DATABASE_SSL_CA;
  }

  return {
    connectionString: url.toString(),
    poolOptions: {
      max: parseIntegerSetting(environment, 'DATABASE_POOL_MAX', DEFAULTS.max, LIMITS.max),
      connectionTimeoutMillis: parseIntegerSetting(
        environment,
        'DATABASE_CONNECTION_TIMEOUT_MS',
        DEFAULTS.connectionTimeoutMillis,
        LIMITS.connectionTimeoutMillis
      ),
      idleTimeoutMillis: parseIntegerSetting(
        environment,
        'DATABASE_IDLE_TIMEOUT_MS',
        DEFAULTS.idleTimeoutMillis,
        LIMITS.idleTimeoutMillis
      ),
      statement_timeout: parseIntegerSetting(
        environment,
        'DATABASE_STATEMENT_TIMEOUT_MS',
        DEFAULTS.statementTimeoutMillis,
        LIMITS.statementTimeoutMillis
      ),
      ssl
    }
  };
};

const validatePostgresConfig = (environment = process.env) => (
  buildPostgresConfig(environment).poolOptions
);

class PostgresDatabase {
  constructor(environment = process.env, { PoolClass = Pool, logger = console } = {}) {
    const { connectionString, poolOptions } = buildPostgresConfig(environment);
    this.dialect = 'postgres';
    this.pool = new PoolClass({
      ...poolOptions,
      connectionString
    });
    this.logger = logger;
    this.initialized = false;
    this.ready = false;
    this.closed = false;
    this.closePromise = null;
    this.pool.on('error', error => {
      this.ready = false;
      this.logger.error(
        'PostgreSQL pool reported an idle connection error.',
        safeErrorCode(error) || 'UNKNOWN'
      );
    });
  }

  assertUsable() {
    if (this.closed) throw new Error('PostgreSQL database is closed.');
    if (!this.initialized) throw new Error('PostgreSQL database has not been initialized.');
  }

  async runQuery(queryable, sql, parameters = []) {
    if (typeof sql !== 'string' || !sql.trim()) {
      throw new TypeError('SQL query must be a non-empty string.');
    }
    if (!Array.isArray(parameters)) {
      throw new TypeError('SQL query parameters must be provided as an array.');
    }
    try {
      return await queryable.query(sql, parameters);
    } catch (error) {
      if (isConnectionError(error)) this.ready = false;
      throw new PostgresDatabaseError('PostgreSQL query failed.', error);
    }
  }

  async runScript(queryable, sql) {
    if (typeof sql !== 'string' || !sql.trim()) {
      throw new TypeError('SQL query must be a non-empty string.');
    }
    try {
      await queryable.query(sql);
    } catch (error) {
      if (isConnectionError(error)) this.ready = false;
      throw new PostgresDatabaseError('PostgreSQL query failed.', error);
    }
  }

  execScript(sql) {
    this.assertUsable();
    return this.runScript(this.pool, sql);
  }

  async initialize() {
    if (this.closed) throw new Error('PostgreSQL database is closed.');
    if (this.initialized && this.ready) return;

    let client;
    let releaseError;
    try {
      client = await this.pool.connect();
      await this.runQuery(client, 'SELECT 1');
      this.initialized = true;
      this.ready = true;
    } catch (error) {
      this.ready = false;
      if (client && isConnectionError(error)) releaseError = error;
      if (error instanceof PostgresDatabaseError) throw error;
      throw new PostgresDatabaseError('PostgreSQL connection verification failed.', error);
    } finally {
      if (client) client.release(releaseError);
    }
  }

  isReady() {
    return this.initialized && this.ready && !this.closed;
  }

  async verifyConnection() {
    this.assertUsable();
    await this.query('SELECT 1');
    return true;
  }

  async query(sql, parameters = []) {
    this.assertUsable();
    const result = await this.runQuery(this.pool, sql, parameters);
    this.ready = true;
    return result;
  }

  async transaction(callback) {
    this.assertUsable();
    if (typeof callback !== 'function') {
      throw new TypeError('PostgreSQL transaction requires a callback.');
    }

    let client;
    let transactionStarted = false;
    let transactionActive = false;
    let acceptingTransactionQueries = false;
    const inFlightTransactionQueries = new Set();
    let releaseError;
    try {
      try {
        client = await this.pool.connect();
      } catch (error) {
        if (isConnectionError(error)) this.ready = false;
        throw new PostgresDatabaseError('Could not acquire a PostgreSQL transaction connection.', error);
      }

      await this.runQuery(client, 'BEGIN');
      transactionStarted = true;
      transactionActive = true;
      acceptingTransactionQueries = true;
      const transactionIsActive = () => {
        if (!transactionActive || !acceptingTransactionQueries) {
          return false;
        }
        return true;
      };
      const trackTransactionQuery = operation => {
        if (!transactionIsActive()) {
          return Promise.reject(new Error('PostgreSQL transaction is no longer active.'));
        }
        const queryPromise = operation();
        inFlightTransactionQueries.add(queryPromise);
        queryPromise.catch(() => {});
        return queryPromise;
      };
      const settleTransactionQueries = async () => {
        const settled = await Promise.allSettled([...inFlightTransactionQueries]);
        inFlightTransactionQueries.clear();
        return settled.filter(result => result.status === 'rejected').map(result => result.reason);
      };
      const transaction = applyDatabaseContract({
        dialect: this.dialect,
        query: (sql, parameters = []) => {
          return trackTransactionQuery(() => this.runQuery(client, sql, parameters));
        },
        execScript: sql => {
          return trackTransactionQuery(() => this.runScript(client, sql));
        }
      });
      for (const method of ['get', 'all', 'run', 'exec']) {
        const operation = transaction[method];
        transaction[method] = (...args) => {
          const promise = operation.apply(transaction, args);
          promise.catch(() => {});
          return promise;
        };
      }
      const result = await callback(transaction);
      acceptingTransactionQueries = false;
      const queryErrors = await settleTransactionQueries();
      if (queryErrors.length) {
        throw queryErrors.length === 1
          ? queryErrors[0]
          : new AggregateError(queryErrors, 'Multiple PostgreSQL transaction queries failed.');
      }
      transactionActive = false;
      try {
        await this.runQuery(client, 'COMMIT');
      } catch (error) {
        releaseError = error;
        const outcomeError = new PostgresDatabaseError(
          'PostgreSQL transaction outcome is unknown; do not retry the operation automatically.',
          error,
          { outcomeUnknown: true }
        );
        outcomeError.cause = error;
        throw outcomeError;
      }
      transactionStarted = false;
      this.ready = true;
      return result;
    } catch (error) {
      acceptingTransactionQueries = false;
      transactionActive = false;
      let transactionError = error;
      const queryErrors = await Promise.allSettled([...inFlightTransactionQueries]);
      inFlightTransactionQueries.clear();
      const additionalQueryErrors = queryErrors
        .filter(result => result.status === 'rejected' && result.reason !== error)
        .map(result => result.reason);
      if (additionalQueryErrors.length) {
        transactionError = new AggregateError(
          [error, ...additionalQueryErrors],
          'PostgreSQL transaction and in-flight queries failed.'
        );
      }
      if (transactionStarted && client) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          releaseError = rollbackError;
          this.ready = false;
          const rollbackOutcomeError = new PostgresDatabaseError(
            'PostgreSQL transaction rollback failed; transaction outcome may be unknown.',
            rollbackError,
            { outcomeUnknown: true }
          );
          rollbackOutcomeError.cause = rollbackError;
          transactionError = new AggregateError(
            [transactionError, rollbackOutcomeError],
            'PostgreSQL transaction failed and rollback also failed; transaction outcome may be unknown.'
          );
          transactionError.outcomeUnknown = true;
        }
      }
      throw transactionError;
    } finally {
      transactionActive = false;
      if (client) client.release(releaseError);
    }
  }

  close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.ready = false;
    this.closePromise = this.pool.end().catch((error) => {
      throw new PostgresDatabaseError('PostgreSQL pool shutdown failed.', error);
    });
    return this.closePromise;
  }
}

applyDatabaseContract(PostgresDatabase.prototype);

const createPostgresDatabase = (environment = process.env, options) => (
  new PostgresDatabase(environment, options)
);

createPostgresDatabase.PostgresDatabase = PostgresDatabase;
createPostgresDatabase.PostgresDatabaseError = PostgresDatabaseError;
createPostgresDatabase.validatePostgresConfig = validatePostgresConfig;
createPostgresDatabase.isConnectionError = isConnectionError;

module.exports = createPostgresDatabase;
