const { translatePlaceholders } = require('./database-contract');

const query = (database, sql, parameters = [], queryable = database) => {
  if (typeof queryable.query === 'function') {
    return queryable.query(translatePlaceholders(sql, database.dialect), parameters);
  }
  throw new TypeError('Authentication database must support asynchronous queries or SQLite statements.');
};

const get = (database, sql, parameters = [], queryable = database) => {
  if (typeof queryable.get === 'function') {
    return queryable.get(sql, parameters);
  }
  if (typeof queryable.query === 'function') {
    return query(database, sql, parameters, queryable).then(result => result.rows[0]);
  }
  return queryable.prepare(sql).get(...parameters);
};

const all = (database, sql, parameters = [], queryable = database) => {
  if (typeof queryable.all === 'function') {
    return queryable.all(sql, parameters);
  }
  if (typeof queryable.query === 'function') {
    return query(database, sql, parameters, queryable).then(result => result.rows);
  }
  return queryable.prepare(sql).all(...parameters);
};

const run = (database, sql, parameters = [], queryable = database) => {
  if (typeof queryable.run === 'function') {
    return queryable.run(sql, parameters);
  }
  if (typeof queryable.query === 'function') {
    return query(database, sql, parameters, queryable);
  }
  return queryable.prepare(sql).run(...parameters);
};

module.exports = { all, get, query, run };
