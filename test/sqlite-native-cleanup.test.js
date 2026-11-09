const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

test('SQLite statement garbage collection does not abort the process', () => {
  const result = spawnSync(process.execPath, ['-e', `
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    let allocations = [];
    for (let i = 0; i < 300000; i += 1) {
      if (db.prepare('SELECT 1 AS value').get().value !== 1) {
        throw new Error('Unexpected SQLite query result');
      }
      allocations.push({ value: i });
      if (allocations.length > 1000) allocations = [];
    }
    db.close();
  `], { encoding: 'utf8', timeout: 30000 });

  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  assert.equal(result.status, 0, result.stderr);
});
