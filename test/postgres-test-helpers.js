const cleanupPostgres = async ({ client, connected, schemas = [], databases = [], stop }) => {
  const errors = [];
  try {
    if (stop) {
      try { await stop(); } catch (error) { errors.push(error); }
    }
    for (const database of databases) {
      try { await database.close(); } catch (error) { errors.push(error); }
    }
    if (connected && !errors.length) {
      for (const schema of schemas) {
        try {
          if (!/^propinet_test_[a-z0-9_]+$/.test(schema) || Buffer.byteLength(schema, 'utf8') > 63) {
            throw new Error('Refusing to drop a non-test schema.');
          }
          await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        } catch (error) { errors.push(error); }
      }
    }
  } finally {
    try { await client.end(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, 'PostgreSQL test cleanup failed.');
};

module.exports = { cleanupPostgres };