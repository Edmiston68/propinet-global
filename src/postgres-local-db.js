const path = require('node:path');
const { isIP } = require('node:net');
const { Worker } = require('node:worker_threads');
const { createHash, randomUUID } = require('node:crypto');
const { Client } = require('pg');
const parseConnectionString = require('pg-connection-string').parse;
const { isDevelopmentEnvironment } = require('./runtime-environment');

const HEADER_BYTES = 16;
const BUFFER_BYTES = 16 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30000;
const TABLES_WITH_IDS = new Set([
  'users',
  'listings',
  'messages',
  'reports',
  'saved_listings',
  'investment_opportunities',
  'investment_interests',
  'investment_orders',
  'investor_groups',
  'investor_group_posts',
  'investor_group_proposals',
  'cleaning_service_requests',
  'admin_audit_log',
  'billing_transactions',
  'subscriptions',
  'ad_campaigns',
  'promotional_campaigns'
]);
const TIMESTAMP_COLUMNS = [
  'created_at',
  'updated_at',
  'reviewed_at',
  'resolved_at',
  'completed_at',
  'joined_at',
  'closes_at',
  'starts_at',
  'ends_at',
  'cancelled_at',
  'paid_at',
  'consent_at'
];

const ISOLATED_NAME_PATTERN = /^propinet_test_[a-z0-9_]+$/;
const MAX_POSTGRES_IDENTIFIER_BYTES = 63;

const validateIsolatedName = (value, label) => {
  if (
    typeof value !== 'string'
    || !ISOLATED_NAME_PATTERN.test(value)
    || Buffer.byteLength(value, 'utf8') > MAX_POSTGRES_IDENTIFIER_BYTES
  ) {
    throw new Error(`${label} must be an explicitly configured isolated propinet_test_* name.`);
  }
  return value;
};

const validateLocalConnection = (connectionString, environment = process.env) => {
  if (!isDevelopmentEnvironment(environment)) {
    throw new Error('The local PostgreSQL integration requires an explicit development environment.');
  }
  if (environment.LOCAL_POSTGRES_ENABLED !== 'true') {
    throw new Error('Set LOCAL_POSTGRES_ENABLED=true to opt in to local PostgreSQL testing.');
  }

  const expectedDatabase = validateIsolatedName(
    environment.LOCAL_POSTGRES_DATABASE,
    'LOCAL_POSTGRES_DATABASE'
  );
  const schema = validateIsolatedName(
    environment.LOCAL_POSTGRES_SCHEMA,
    'LOCAL_POSTGRES_SCHEMA'
  );

  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('LOCAL_POSTGRES_URL must be a valid PostgreSQL connection URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('LOCAL_POSTGRES_URL must use the postgres or postgresql protocol.');
  }
  if (!url.pathname || url.pathname === '/') {
    throw new Error('LOCAL_POSTGRES_URL must explicitly name the isolated database.');
  }
  const configuredDatabases = [
    ...url.searchParams.getAll('database'),
    ...url.searchParams.getAll('dbname')
  ];
  if (configuredDatabases.some(database => database !== expectedDatabase)) {
    throw new Error('LOCAL_POSTGRES_URL database query parameters must match LOCAL_POSTGRES_DATABASE.');
  }

  let connectionParameters;
  try {
    const parsedConnection = parseConnectionString(connectionString);
    connectionParameters = new Client({
      ...parsedConnection,
      host: parsedConnection.host || environment.PGHOST || 'localhost'
    }).connectionParameters;
  } catch {
    throw new Error('LOCAL_POSTGRES_URL must be a valid PostgreSQL connection URL.');
  }
  if (connectionParameters.database !== expectedDatabase) {
    throw new Error('LOCAL_POSTGRES_URL database must match LOCAL_POSTGRES_DATABASE.');
  }
  if (environment.PGDATABASE && environment.PGDATABASE !== expectedDatabase) {
    throw new Error('PGDATABASE conflicts with LOCAL_POSTGRES_DATABASE.');
  }
  const hostname = String(connectionParameters.host || '').replace(/^\[|\]$/g, '').toLowerCase();
  const ipVersion = isIP(hostname);
  const isLoopback = hostname === 'localhost'
    || (ipVersion === 4 && hostname.startsWith('127.'))
    || (ipVersion === 6 && new URL(`http://[${hostname}]/`).hostname === '[::1]');
  if (!isLoopback) {
    throw new Error('LOCAL_POSTGRES_URL must point to a loopback host.');
  }

  return { database: expectedDatabase, schema };
};

const replaceSchemaCode = (statement, pattern, replacement, identifiers = []) => {
  const exposedIdentifiers = new Set(identifiers.map(name => name.toLowerCase()));
  const mask = statement.replace(
    /'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\//g,
    text => text.startsWith('"') && exposedIdentifiers.has(text.slice(1, -1).toLowerCase())
      ? text : text.replace(/[^\n]/g, ' ')
  );
  const matches = [...mask.matchAll(pattern)];
  for (const match of matches.reverse()) {
    const value = typeof replacement === 'function' ? replacement(...match) : replacement;
    statement = statement.slice(0, match.index) + value + statement.slice(match.index + match[0].length);
  }
  return statement;
};

const convertSchemaStatement = (statement) => {
  let converted = replaceSchemaCode(statement, /^\s*CREATE TABLE\b(?!\s+IF\s+NOT\s+EXISTS\b)/gi,
    match => `${match} IF NOT EXISTS`);
  converted = replaceSchemaCode(converted, /^\s*CREATE (UNIQUE )?INDEX\b(?!\s+IF\s+NOT\s+EXISTS\b)/gi,
    (match) => `${match} IF NOT EXISTS`);
  converted = replaceSchemaCode(converted, /\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi, 'SERIAL PRIMARY KEY');
  converted = replaceSchemaCode(converted, /(\bwindow_started_at\b|"window_started_at")\s+INTEGER\b/gi,
    (match, name) => `${name} BIGINT`, ['window_started_at']);
  const timestampNames = TIMESTAMP_COLUMNS.join('|');
  converted = replaceSchemaCode(converted,
    new RegExp(`(\\b(?:${timestampNames})\\b|"(?:${timestampNames})")\\s+TEXT\\b`, 'gi'),
    (match, name) => `${name} TIMESTAMPTZ`, TIMESTAMP_COLUMNS
  );
  return converted;
};

const normalizeSqliteIdentifiers = (sql) => {
  let result = '';
  for (let index = 0; index < sql.length;) {
    const start = index;
    const character = sql[index];
    if (character === '-' && sql[index + 1] === '-') {
      const end = sql.indexOf('\n', index + 2);
      index = end === -1 ? sql.length : end + 1;
    } else if (character === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2);
      if (end === -1) throw new Error('Unterminated comment in PostgreSQL schema.');
      index = end + 2;
    } else if (character === "'" || character === '"' || character === '`' || character === '[') {
      const closing = character === '[' ? ']' : character;
      index += 1;
      let value = '';
      let closed = false;
      while (index < sql.length) {
        if (sql[index] === closing) {
          if (closing !== ']' && sql[index + 1] === closing) {
            value += closing;
            index += 2;
          } else {
            index += 1;
            closed = true;
            break;
          }
        } else {
          value += sql[index++];
        }
      }
      if (!closed) throw new Error('Unterminated quoted value in PostgreSQL schema.');
      if (character === '`' || character === '[') {
        result += `"${value.replace(/"/g, '""')}"`;
        continue;
      }
    } else {
      index += 1;
    }
    result += sql.slice(start, index);
  }
  return result;
};

const identifierPattern = '(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)';
const sqlSpace = '(?:\\s|--[^\\n]*(?:\\n|$)|/\\*[\\s\\S]*?\\*/)';
const identifierValue = identifier => identifier.startsWith('"')
  ? identifier.slice(1, -1).replace(/""/g, '"')
  : identifier.toLowerCase();
const quoteIdentifier = identifier => `"${identifier.replace(/"/g, '""')}"`;

const topLevelWords = (sql) => {
  const words = [];
  let depth = 0;
  for (let index = 0; index < sql.length;) {
    const character = sql[index];
    if (character === '-' && sql[index + 1] === '-') {
      const end = sql.indexOf('\n', index + 2);
      index = end === -1 ? sql.length : end + 1;
    } else if (character === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2);
      if (end === -1) throw new Error('Unterminated comment in PostgreSQL table definition.');
      index = end + 2;
    } else if (character === "'" || character === '"' || character === '`' || character === '[') {
      const closing = character === '[' ? ']' : character;
      const start = index++;
      let closed = false;
      while (index < sql.length) {
        if (sql[index] === closing) {
          if (closing !== ']' && sql[index + 1] === closing) index += 2;
          else {
            index += 1;
            closed = true;
            break;
          }
        } else {
          index += 1;
        }
      }
      if (!closed) throw new Error('Unterminated quoted value in PostgreSQL table definition.');
      if (depth === 0 && character !== "'") words.push({ text: sql.slice(start, index), start, end: index, quoted: true });
    } else if (character === '(') {
      depth += 1;
      index += 1;
    } else if (character === ')') {
      depth -= 1;
      index += 1;
    } else if (/[A-Za-z_]/.test(character)) {
      const start = index++;
      while (index < sql.length && /[A-Za-z0-9_$]/.test(sql[index])) index += 1;
      if (depth === 0) words.push({ text: sql.slice(start, index), start, end: index, quoted: false });
    } else {
      index += 1;
    }
  }
  return words;
};

const splitInlineReference = (item) => {
  const words = topLevelWords(item);
  const referenceIndexes = words
    .map((word, index) => !word.quoted && word.text.toUpperCase() === 'REFERENCES' ? index : -1)
    .filter(index => index > 0);
  if (!referenceIndexes.length) return null;
  if (referenceIndexes.length !== 1) throw new Error('Multiple inline REFERENCES clauses are not supported.');

  const referenceIndex = referenceIndexes[0];
  const reference = words[referenceIndex];
  const column = words[0];
  if (!column || column.text.startsWith('[') || column.text.startsWith('`')) {
    throw new Error('Unsupported column identifier in inline REFERENCES clause.');
  }

  let start = reference.start;
  let name = '';
  if (referenceIndex >= 3 && !words[referenceIndex - 2].quoted
      && words[referenceIndex - 2].text.toUpperCase() === 'CONSTRAINT') {
    start = words[referenceIndex - 2].start;
    name = `CONSTRAINT ${words[referenceIndex - 1].text} `;
  }

  const target = new RegExp(
    `^REFERENCES${sqlSpace}+${identifierPattern}(?:${sqlSpace}*\\(${sqlSpace}*${identifierPattern}${sqlSpace}*\\))?`, 'i'
  ).exec(item.slice(reference.start));
  if (!target) throw new Error('Unsupported inline REFERENCES target.');
  let end = reference.start + target[0].length;
  const option = new RegExp(
    `^${sqlSpace}+(?:ON${sqlSpace}+(?:DELETE|UPDATE)${sqlSpace}+(?:SET${sqlSpace}+(?:NULL|DEFAULT)|NO${sqlSpace}+ACTION|CASCADE|RESTRICT)|MATCH${sqlSpace}+${identifierPattern}|(?:NOT${sqlSpace}+)?DEFERRABLE(?:${sqlSpace}+INITIALLY${sqlSpace}+(?:DEFERRED|IMMEDIATE))?)`, 'i'
  );
  while (true) {
    const match = option.exec(item.slice(end));
    if (!match) break;
    end += match[0].length;
  }
  if (new RegExp(`^${sqlSpace}*(?:\\.|(?:ON|MATCH|DEFERRABLE|INITIALLY)\\b)`, 'i').test(item.slice(end))) {
    throw new Error('Unsupported inline REFERENCES option.');
  }

  return {
    column: `${item.slice(0, start)}${item.slice(end)}`,
    constraint: `${name}FOREIGN KEY (${column.text}) ${item.slice(reference.start, end)}`
  };
};

const normalizeForeignKeyMatch = (constraint) => {
  const words = topLevelWords(constraint);
  const referenceIndex = words.findIndex(word => !word.quoted && word.text.toUpperCase() === 'REFERENCES');
  for (let index = words.length - 1; index > referenceIndex + 1; index -= 1) {
    if (!words[index].quoted && words[index].text.toUpperCase() === 'MATCH') {
      if (!words[index + 1]) throw new Error('Unsupported foreign-key MATCH clause.');
      // SQLite parses MATCH names but enforces MATCH SIMPLE for every foreign key.
      constraint = constraint.slice(0, words[index].start) + constraint.slice(words[index + 1].end);
    }
  }
  return constraint;
};

const splitTableDefinition = (statement) => {
  const tableMatch = statement.match(new RegExp(
    `^\\s*CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?\\s+(${identifierPattern})\\s*\\(`, 'i'
  ));
  if (!tableMatch) {
    if (/^\s*CREATE\s+TABLE\b/i.test(statement)) {
      throw new Error('Unsupported PostgreSQL table definition.');
    }
    return null;
  }

  const tableName = tableMatch[1];
  const tableValue = identifierValue(tableName);
  if (Buffer.byteLength(tableValue, 'utf8') > MAX_POSTGRES_IDENTIFIER_BYTES) {
    throw new Error('PostgreSQL table identifier exceeds 63 bytes.');
  }
  const openingIndex = statement.indexOf('(', tableMatch.index + tableMatch[0].length - 1);
  const items = [];
  let itemStart = openingIndex + 1;
  let depth = 1;
  let quote = null;
  let closingIndex = -1;

  for (let index = openingIndex + 1; index < statement.length; index += 1) {
    const character = statement[index];
    const next = statement[index + 1];

    if (quote) {
      if (character === quote) {
        if (next === quote) index += 1;
        else quote = null;
      }
      continue;
    }

    if (character === '-' && next === '-') {
      const end = statement.indexOf('\n', index + 2);
      index = end === -1 ? statement.length : end;
    } else if (character === '/' && next === '*') {
      const end = statement.indexOf('*/', index + 2);
      if (end === -1) throw new Error(`Unterminated comment in table definition for ${tableName}.`);
      index = end + 1;
    } else if (character === "'" || character === '"' || character === '`') {
      quote = character;
    } else if (character === '(') {
      depth += 1;
    } else if (character === ')') {
      depth -= 1;
      if (depth === 0) {
        items.push(statement.slice(itemStart, index));
        closingIndex = index;
        break;
      }
    } else if (character === ',' && depth === 1) {
      items.push(statement.slice(itemStart, index));
      itemStart = index + 1;
    }
  }

  if (closingIndex === -1) {
    throw new Error(`Could not parse PostgreSQL table definition for ${tableName}.`);
  }

  const foreignKeys = [];
  const columns = [];
  for (const item of items) {
    const words = topLevelWords(item);
    const first = words[0];
    const firstWord = first && !first.quoted ? first.text.toUpperCase() : '';
    const foreignIndex = firstWord === 'CONSTRAINT' ? 2 : 0;
    if (words[foreignIndex] && !words[foreignIndex].quoted
        && words[foreignIndex].text.toUpperCase() === 'FOREIGN'
        && words[foreignIndex + 1] && !words[foreignIndex + 1].quoted
        && words[foreignIndex + 1].text.toUpperCase() === 'KEY') {
      const reference = words.find(word => !word.quoted && word.text.toUpperCase() === 'REFERENCES');
      if (!reference || new RegExp(
        `^REFERENCES${sqlSpace}+${identifierPattern}${sqlSpace}*\\.`, 'i'
      ).test(item.slice(reference.start))) {
        throw new Error('Unsupported table-level REFERENCES target.');
      }
      foreignKeys.push(normalizeForeignKeyMatch(item.slice(first.start).trim()));
      continue;
    }
    const inline = splitInlineReference(item);
    if (inline) {
      columns.push(inline.column);
      foreignKeys.push(normalizeForeignKeyMatch(inline.constraint));
    } else {
      columns.push(item);
    }
  }

  const constraintNames = new Set();
  return {
    tableStatement: `${statement.slice(0, openingIndex + 1)}${columns.join(', ')}${statement.slice(closingIndex)}`,
    foreignKeyStatements: foreignKeys.map((constraint, index) => {
      const words = topLevelWords(constraint);
      const namedConstraint = words[0] && !words[0].quoted
        && words[0].text.toUpperCase() === 'CONSTRAINT';
      let generated = `${tableValue}_fk_${index + 1}`;
      if (Buffer.byteLength(generated, 'utf8') > MAX_POSTGRES_IDENTIFIER_BYTES) {
        generated = `propinet_fk_${createHash('sha256').update(generated).digest('hex').slice(0, 40)}`;
      }
      const name = namedConstraint ? words[1].text
        : /^[a-z_][a-z0-9_]*$/.test(generated) ? generated : quoteIdentifier(generated);
      const nameValue = identifierValue(name);
      if (Buffer.byteLength(nameValue, 'utf8') > MAX_POSTGRES_IDENTIFIER_BYTES) {
        throw new Error('PostgreSQL constraint identifier exceeds 63 bytes.');
      }
      if (constraintNames.has(nameValue)) {
        throw new Error(`Duplicate PostgreSQL foreign key constraint ${nameValue}.`);
      }
      constraintNames.add(nameValue);
      const definition = namedConstraint
        ? `CONSTRAINT ${name} ${constraint.slice(words[1].end).trimStart()}`
        : `CONSTRAINT ${name} ${constraint}`;
      return `ALTER TABLE ${tableName} DROP CONSTRAINT IF EXISTS ${name}, ADD ${definition};`;
    })
  };
};

const prepareSchemaStatements = (schemaStatements) => {
  const tableStatements = [];
  const otherStatements = [];
  const foreignKeyStatements = [];

  for (const statement of schemaStatements) {
    const normalized = normalizeSqliteIdentifiers(statement);
    const tableDefinition = splitTableDefinition(normalized);
    if (!tableDefinition) {
      const words = topLevelWords(normalized);
      if (words[0]?.text.toUpperCase() === 'CREATE'
          && ['TABLE', 'TEMP', 'TEMPORARY'].includes(words[1]?.text.toUpperCase())) {
        throw new Error('Unsupported PostgreSQL table definition.');
      }
      otherStatements.push(normalized);
      continue;
    }
    tableStatements.push(tableDefinition.tableStatement);
    foreignKeyStatements.push(...tableDefinition.foreignKeyStatements);
  }

  return [...tableStatements, ...otherStatements, ...foreignKeyStatements];
};

const convertQuestionMarkPlaceholders = (sql) => {
  let output = '';
  let parameterIndex = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];

    if (lineComment) {
      output += character;
      if (character === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      output += character;
      if (character === '*' && next === '/') {
        output += next;
        index += 1;
        blockComment = false;
      }
      continue;
    }
    if (quote) {
      output += character;
      if (character === quote) {
        if (next === quote) {
          output += next;
          index += 1;
        } else {
          quote = null;
        }
      } else if (character === '\\' && quote === "'" && next) {
        output += next;
        index += 1;
      }
      continue;
    }

    if (character === '-' && next === '-') {
      output += '--';
      index += 1;
      lineComment = true;
    } else if (character === '/' && next === '*') {
      output += '/*';
      index += 1;
      blockComment = true;
    } else if (character === "'" || character === '"') {
      output += character;
      quote = character;
    } else if (character === '?') {
      parameterIndex += 1;
      output += `$${parameterIndex}`;
    } else {
      output += character;
    }
  }

  return output;
};

const convertSql = (sql, command) => {
  if (/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(sql)) {
    throw new Error('INSERT OR IGNORE is not supported by the local PostgreSQL adapter.');
  }
  let converted = sql
    .replace(/\bdatetime\s*\(([^()]*)\)/gi, '$1')
    .replace(/\bAS\s+([a-z][A-Za-z0-9_]*[A-Z][A-Za-z0-9_]*)\b/g, 'AS "$1"');
  const premiumPlanExpression = converted.match(
    /(\(\s*SELECT\s+p\.display_name\s+FROM\s+subscriptions\s+s\b[\s\S]*?\bORDER\s+BY\s+s\.ends_at\s+DESC\s+LIMIT\s+1\s*\))\s+AS\s+premium_plan\b/i
  )?.[1];
  if (premiumPlanExpression) {
    converted = converted.replace(
      /\bCASE\s+WHEN\s+premium_plan\s+IS\s+NOT\s+NULL\s+THEN\s+1\s+ELSE\s+0\s+END\b/i,
      `CASE WHEN ${premiumPlanExpression} IS NOT NULL THEN 1 ELSE 0 END`
    );
  }
  converted = convertQuestionMarkPlaceholders(converted);

  if (command === 'run' && /^\s*INSERT\b/i.test(converted) && !/\bRETURNING\b/i.test(converted)) {
    const tableName = converted.match(/^\s*INSERT\s+INTO\s+([a-z_]+)/i)?.[1]?.toLowerCase();
    if (tableName && TABLES_WITH_IDS.has(tableName)) converted += ' RETURNING id';
  }
  return converted;
};

const executeTransaction = (database, callback, args) => {
  let transactionStarted = false;
  try {
    database.exec('BEGIN');
    transactionStarted = true;
    database.prepare('SELECT pg_advisory_xact_lock(20532, 1)').get();
    const result = callback(...args);
    if (result && typeof result.then === 'function') {
      throw new Error('Local PostgreSQL transactions must use synchronous callbacks.');
    }
    database.exec('COMMIT');
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted && database.worker) {
      try {
        database.exec('ROLLBACK');
      } catch {
        try {
          database.close();
        } catch {
          database.worker = null;
        }
      }
    }
    throw error;
  }
};

class LocalPostgresDatabase {
  constructor(connectionString, schemaStatements, configuration = validateLocalConnection(connectionString)) {
    this.sharedBuffer = new SharedArrayBuffer(BUFFER_BYTES);
    this.worker = new Worker(path.join(__dirname, 'postgres-local-worker.js'), {
      workerData: {
        connectionString,
        database: configuration.database,
        schema: configuration.schema,
        sharedBuffer: this.sharedBuffer
      }
    });
    this.worker.unref();
    this.control = new Int32Array(this.sharedBuffer, 0, HEADER_BYTES / Int32Array.BYTES_PER_ELEMENT);
    this.payload = Buffer.from(this.sharedBuffer, HEADER_BYTES);
    this.lastChanges = 0;

    try {
      const startupWait = Atomics.wait(this.control, 0, 0, REQUEST_TIMEOUT_MS);
      if (startupWait === 'timed-out') throw new Error('Could not connect to the local PostgreSQL server.');
      const startupResponse = JSON.parse(
        this.payload.subarray(0, Atomics.load(this.control, 2)).toString('utf8')
      );
      Atomics.store(this.control, 0, 0);
      Atomics.notify(this.control, 0);
      if (startupResponse.error) throw new Error(startupResponse.error.message);
      try {
        this.transaction(() => {
          for (const statement of prepareSchemaStatements(schemaStatements)) {
            const constraint = statement.match(new RegExp(
              `^ALTER TABLE (${identifierPattern}) DROP CONSTRAINT IF EXISTS (${identifierPattern}), ADD CONSTRAINT (${identifierPattern})`, 'i'
            ));
            if (constraint) {
              const constraintName = identifierValue(constraint[2]);
              const findConstraint = this.prepare(`
                SELECT contype, pg_get_constraintdef(oid) AS definition FROM pg_constraint
                WHERE conrelid = to_regclass(?) AND conname = ?
              `);
              const existing = findConstraint.get(constraint[1], constraintName);
              if (existing && existing.contype !== 'f') {
                throw new Error(`Constraint ${constraintName} on ${constraint[1]} is not a foreign key.`);
              }
              if (existing) {
                const temporaryName = `propinet_fk_compare_${randomUUID().replaceAll('-', '')}`;
                const temporaryStatement = statement.replace(
                  constraint[0], `ALTER TABLE ${constraint[1]} ADD CONSTRAINT ${temporaryName}`
                );
                this.request({ command: 'query', sql: temporaryStatement, parameters: [] });
                const temporary = findConstraint.get(constraint[1], temporaryName);
                if (!temporary || temporary.definition !== existing.definition) {
                  throw new Error(`Foreign key constraint ${constraintName} on ${constraint[1]} differs from the requested schema.`);
                }
                this.request({
                  command: 'query',
                  sql: `ALTER TABLE ${constraint[1]} DROP CONSTRAINT ${temporaryName}`,
                  parameters: []
                });
                continue;
              }
            }
            this.request({ command: 'query', sql: convertSchemaStatement(statement), parameters: [] });
          }
        })();
      } catch (error) {
        error.message = `Could not initialize local PostgreSQL schema: ${error.message}`;
        throw error;
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  request(message) {
    if (!this.worker) throw new Error('The local PostgreSQL connection is closed.');
    const encoded = Buffer.from(JSON.stringify(message));
    if (encoded.length > this.payload.length) {
      throw new Error('The local PostgreSQL request exceeds the supported message size.');
    }

    this.payload.set(encoded, 0);
    Atomics.store(this.control, 1, encoded.length);
    Atomics.store(this.control, 0, 1);
    Atomics.notify(this.control, 0);

    const waitResult = Atomics.wait(this.control, 0, 1, REQUEST_TIMEOUT_MS);
    if (waitResult === 'timed-out') {
      this.close();
      throw new Error('The local PostgreSQL query timed out; the connection was closed.');
    }

    const responseLength = Atomics.load(this.control, 2);
    const response = JSON.parse(this.payload.subarray(0, responseLength).toString('utf8'));
    Atomics.store(this.control, 0, 0);
    Atomics.notify(this.control, 0);
    if (response.error) {
      const error = new Error(response.error.message);
      error.code = response.error.code === '23505'
        ? 'SQLITE_CONSTRAINT_UNIQUE'
        : response.error.code;
      error.constraint = response.error.constraint;
      throw error;
    }
    return response;
  }

  prepare(sql) {
    const execute = (command, parameters) => {
      const response = this.request({
        command: 'query',
        sql: convertSql(sql, command),
        parameters
      });
      this.lastChanges = response.rowCount;
      return response;
    };

    return {
      get: (...parameters) => {
        if (/^\s*SELECT\s+changes\(\)/i.test(sql)) return { count: this.lastChanges };
        return execute('get', parameters).rows[0];
      },
      all: (...parameters) => execute('all', parameters).rows,
      run: (...parameters) => {
        const result = execute('run', parameters);
        return {
          changes: result.rowCount,
          lastInsertRowid: result.rows[0]?.id
        };
      }
    };
  }

  exec(sql) {
    this.request({ command: 'query', sql: convertSql(sql, 'exec'), parameters: [] });
    return this;
  }

  transaction(callback) {
    const runTransaction = (...args) => {
      return executeTransaction(this, callback, args);
    };
    runTransaction.immediate = runTransaction;
    return runTransaction;
  }

  close() {
    if (!this.worker) return;
    const worker = this.worker;
    this.worker = null;
    Atomics.store(this.control, 0, -1);
    Atomics.notify(this.control, 0);
    worker.terminate();
  }
}

const createLocalPostgresDatabase = (connectionString, schemaStatements, configuration) => (
  new LocalPostgresDatabase(connectionString, schemaStatements, configuration)
);
createLocalPostgresDatabase.validateLocalConnection = validateLocalConnection;
createLocalPostgresDatabase.convertSchemaStatement = convertSchemaStatement;
createLocalPostgresDatabase.prepareSchemaStatements = prepareSchemaStatements;
createLocalPostgresDatabase.convertSql = convertSql;
createLocalPostgresDatabase.executeTransaction = executeTransaction;

module.exports = createLocalPostgresDatabase;
