// Shared asynchronous database contract. Every adapter (and every transaction
// object) exposes get/all/run/exec on top of its native query(sql, parameters).
// Portable SQL uses `?` placeholders; the PostgreSQL dialect rewrites them to
// $1..$n, skipping quoted text, identifiers, comments, and dollar-quoted text.

const translatePlaceholders = (sql, dialect) => {
  if (typeof sql !== 'string' || !sql.trim()) {
    throw new TypeError('SQL query must be a non-empty string.');
  }
  if (dialect !== 'postgres') return sql;

  let output = '';
  let index = 0;
  let quote = null;
  for (let position = 0; position < sql.length; position += 1) {
    const character = sql[position];
    if (quote) {
      output += character;
      if (character === quote) {
        if (sql[position + 1] === quote) {
          output += sql[position + 1];
          position += 1;
        } else {
          quote = null;
        }
      }
    } else if (character === '-' && sql[position + 1] === '-') {
      const end = sql.indexOf('\n', position);
      if (end === -1) {
        output += sql.slice(position);
        break;
      }
      output += sql.slice(position, end + 1);
      position = end;
    } else if (character === '/' && sql[position + 1] === '*') {
      const start = position;
      let depth = 1;
      position += 2;
      while (position < sql.length && depth > 0) {
        if (sql[position] === '/' && sql[position + 1] === '*') {
          depth += 1;
          position += 2;
        } else if (sql[position] === '*' && sql[position + 1] === '/') {
          depth -= 1;
          position += 2;
        } else {
          position += 1;
        }
      }
      output += sql.slice(start, position);
      position -= 1;
    } else if (character === '$') {
      const delimiter = sql.slice(position).match(/^\$(?:[a-z_][a-z0-9_]*)?\$/i)?.[0];
      if (delimiter) {
        const end = sql.indexOf(delimiter, position + delimiter.length);
        if (end === -1) {
          output += sql.slice(position);
          break;
        }
        output += sql.slice(position, end + delimiter.length);
        position = end + delimiter.length - 1;
      } else {
        output += character;
      }
    } else if (character === "'" || character === '"') {
      quote = character;
      output += character;
    } else if (character === '?') {
      index += 1;
      output += `$${index}`;
    } else {
      output += character;
    }
  }
  return output;
};

const assertParameters = parameters => {
  if (!Array.isArray(parameters)) {
    throw new TypeError('SQL query parameters must be an array.');
  }
};

const normalizeInsertId = value => {
  if (value === undefined || value === null) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : String(value);
};

// Methods are mixed into adapter prototypes and transaction objects. They rely
// on `this.query(sql, parameters)`, `this.execScript(sql)` and `this.dialect`.
const contractMethods = {
  // First row or undefined.
  async get(sql, parameters = []) {
    assertParameters(parameters);
    const result = await this.query(translatePlaceholders(sql, this.dialect), parameters);
    return result.rows[0];
  },

  // Array of rows.
  async all(sql, parameters = []) {
    assertParameters(parameters);
    const result = await this.query(translatePlaceholders(sql, this.dialect), parameters);
    return result.rows;
  },

  // { changes, rowCount, insertId, command }. insertId is the generated id for
  // SQLite INSERTs and the `id` column of a PostgreSQL `RETURNING id` clause;
  // otherwise null.
  async run(sql, parameters = []) {
    assertParameters(parameters);
    const result = await this.query(translatePlaceholders(sql, this.dialect), parameters);
    const command = String(result.command || '').toUpperCase();
    const insertId = result.insertId !== undefined
      ? result.insertId
      : command === 'INSERT' ? result.rows?.[0]?.id : null;
    return {
      changes: result.rowCount ?? 0,
      rowCount: result.rowCount ?? 0,
      insertId: normalizeInsertId(insertId),
      command
    };
  },

  // Executes trusted, parameterless, possibly multi-statement SQL (schema work).
  async exec(sql) {
    if (typeof sql !== 'string' || !sql.trim()) {
      throw new TypeError('SQL query must be a non-empty string.');
    }
    await this.execScript(sql);
  }
};

const applyDatabaseContract = target => Object.assign(target, contractMethods);

const CONTRACT_METHODS = ['query', 'get', 'all', 'run', 'exec', 'transaction', 'close', 'isReady'];

const assertDatabaseContract = database => {
  for (const method of CONTRACT_METHODS) {
    if (typeof database?.[method] !== 'function') {
      throw new TypeError(`Database adapter is missing required method: ${method}.`);
    }
  }
  return database;
};

module.exports = {
  CONTRACT_METHODS,
  applyDatabaseContract,
  assertDatabaseContract,
  contractMethods,
  translatePlaceholders
};
