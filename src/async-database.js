const path = require('node:path');
const createPostgresDatabase = require('./postgres-database');
const AsyncSqliteDatabase = require('./sqlite-async-database');
const { assertDatabaseContract } = require('./database-contract');

const resolveDatabaseConfig = (environment = process.env) => {
  const production = environment.NODE_ENV === 'production';
  const backend = environment.DATABASE_BACKEND;
  const localPostgresRequested = Boolean(
    environment.LOCAL_POSTGRES_URL
    || environment.LOCAL_POSTGRES_DATABASE
    || environment.LOCAL_POSTGRES_SCHEMA
    || environment.LOCAL_POSTGRES_ENABLED === 'true'
  );

  if (!backend && production) {
    throw new Error('Production requires an explicit DATABASE_BACKEND selection.');
  }
  const selectedBackend = backend || 'sqlite';
  if (!['sqlite', 'postgres'].includes(selectedBackend)) {
    throw new Error('DATABASE_BACKEND must be sqlite or postgres.');
  }

  if (selectedBackend === 'postgres') {
    if (environment.NODE_ENV !== 'production') {
      throw new Error('The PostgreSQL application backend is restricted to production configuration.');
    }
    if (localPostgresRequested) {
      throw new Error('Local PostgreSQL test settings cannot be combined with DATABASE_URL.');
    }
    if (typeof environment.DATABASE_URL !== 'string' || !environment.DATABASE_URL.trim()) {
      throw new Error('DATABASE_URL is required when DATABASE_BACKEND=postgres.');
    }
    createPostgresDatabase.validatePostgresConfig(environment);
    return { backend: 'postgres' };
  }

  if (localPostgresRequested) {
    throw new Error('Local PostgreSQL test settings require the existing local PostgreSQL test adapter.');
  }
  if (environment.DATABASE_URL) {
    throw new Error('DATABASE_URL is set but DATABASE_BACKEND is sqlite.');
  }
  const filename = environment.DATABASE_PATH
    || (production ? '' : path.join(__dirname, '..', 'data', 'propinet.db'));
  if (!filename) {
    throw new Error('DATABASE_PATH is required when DATABASE_BACKEND=sqlite in production.');
  }
  if (production && (
    typeof filename !== 'string'
    || !filename.trim()
    || filename.trim() === ':memory:'
    || filename.includes('\0')
  )) {
    throw new Error('Production SQLite requires a persistent DATABASE_PATH.');
  }
  return { backend: 'sqlite', filename };
};

const createAsyncDatabase = async (environment = process.env, options = {}) => {
  const configuration = resolveDatabaseConfig(environment);
  const database = configuration.backend === 'postgres'
    ? new (options.PostgresDatabaseClass || createPostgresDatabase.PostgresDatabase)(
      environment,
      options.postgresOptions
    )
    : new (options.SqliteDatabaseClass || AsyncSqliteDatabase)(
      configuration.filename,
      {
        ...options.sqliteOptions,
        production: environment.NODE_ENV === 'production'
      }
    );

  try {
    assertDatabaseContract(database);
    await database.initialize();
    return database;
  } catch (error) {
    try {
      await database.close();
    } catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        'Database initialization failed and cleanup could not be completed.'
      );
    }
    throw error;
  }
};

createAsyncDatabase.resolveDatabaseConfig = resolveDatabaseConfig;
createAsyncDatabase.DatabaseError = require('./database-errors').DatabaseError;

module.exports = createAsyncDatabase;
