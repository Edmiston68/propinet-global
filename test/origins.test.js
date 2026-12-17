const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseAllowedOrigins } = require('../src/origins');

test('development CORS allows local origins and configured HTTPS origins', () => {
  const origins = parseAllowedOrigins('https://propinet.example, https://www.propinet.example/', { port: 3123 });
  assert.deepEqual([...origins], [
    'http://localhost:3123',
    'http://127.0.0.1:3123',
    'https://propinet.example',
    'https://www.propinet.example'
  ]);
});

test('production CORS requires exact HTTPS origins', () => {
  assert.throws(() => parseAllowedOrigins('', { production: true }), /requires CORS_ORIGIN/);
  assert.throws(() => parseAllowedOrigins('http://propinet.example', { production: true }), /must be HTTPS origins/);
  assert.throws(() => parseAllowedOrigins('https://propinet.example/path', { production: true }), /must be HTTPS origins/);
  assert.throws(() => parseAllowedOrigins('*', { production: true }), /must be valid HTTP or HTTPS origins/);
  assert.deepEqual(
    [...parseAllowedOrigins('https://propinet.example,https://www.propinet.example', { production: true })],
    ['https://propinet.example', 'https://www.propinet.example']
  );
});

test('production rejects loopback origins, including aliases and mapped IPv6', () => {
  for (const origin of [
    'https://localhost',
    'https://api.localhost',
    'https://127.0.0.2',
    'https://127.1',
    'https://[::1]',
    'https://[::ffff:127.0.0.1]'
  ]) {
    assert.throws(() => parseAllowedOrigins(origin, { production: true }), /must be HTTPS origins/);
  }
  assert(parseAllowedOrigins('https://localhost', { production: false }).has('https://localhost'));
});
