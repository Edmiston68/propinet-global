const { Client, types } = require('pg');
const { workerData } = require('node:worker_threads');
const createLocalPostgresDatabase = require('./postgres-local-db');

const HEADER_BYTES = 16;
const control = new Int32Array(workerData.sharedBuffer, 0, HEADER_BYTES / Int32Array.BYTES_PER_ELEMENT);
const payload = Buffer.from(workerData.sharedBuffer, HEADER_BYTES);

types.setTypeParser(20, value => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error('A PostgreSQL bigint exceeds the safe JavaScript integer range.');
  }
  return parsed;
});

const writeResponse = (response, state = 2) => {
  let encoded = Buffer.from(JSON.stringify(response));
  if (encoded.length > payload.length) {
    encoded = Buffer.from(JSON.stringify({
      error: { message: 'The local PostgreSQL response exceeds the supported message size.' }
    }));
  }
  payload.set(encoded, 0);
  Atomics.store(control, 2, encoded.length);
  Atomics.store(control, 0, state);
  Atomics.notify(control, 0);
};

const run = async () => {
  const configuration = createLocalPostgresDatabase.validateLocalConnection(workerData.connectionString);
  if (
    configuration.database !== workerData.database
    || configuration.schema !== workerData.schema
  ) {
    throw new Error('Local PostgreSQL target does not match its validated database and schema configuration.');
  }

  const client = new Client({
    connectionString: workerData.connectionString,
    connectionTimeoutMillis: 5000,
    statement_timeout: 25000
  });
  await client.connect();

  await client.query(`CREATE SCHEMA IF NOT EXISTS "${workerData.schema}"`);
  await client.query(`SET search_path TO "${workerData.schema}"`);
  writeResponse({ ready: true }, 3);
  while (Atomics.load(control, 0) === 3) Atomics.wait(control, 0, 3);

  while (true) {
    let state = Atomics.load(control, 0);
    while (state === 0 || state === 2) {
      Atomics.wait(control, 0, state);
      state = Atomics.load(control, 0);
    }
    if (state === -1) {
      await client.end();
      return;
    }
    if (state !== 1) continue;

    const requestLength = Atomics.load(control, 1);
    try {
      const request = JSON.parse(payload.subarray(0, requestLength).toString('utf8'));
      const result = request.parameters.length
        ? await client.query(request.sql, request.parameters)
        : await client.query(request.sql);
      writeResponse({
        rows: Array.isArray(result) ? [] : result.rows,
        rowCount: Array.isArray(result) ? 0 : result.rowCount
      });
    } catch (error) {
      writeResponse({
        error: {
          message: error.message,
          code: error.code,
          constraint: error.constraint
        }
      });
    }
  }
};

run().catch((error) => {
  writeResponse({
    error: {
      message: error.message,
      code: error.code,
      constraint: error.constraint
    }
  }, 2);
});
