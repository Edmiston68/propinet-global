const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { checkNativeModule, describeNativeFailure } = require('../scripts/check-native-abi');

test('native preflight passes for the current Node version', () => {
  assert.equal(checkNativeModule(), null);
  const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'check-native-abi.js')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`Node ${process.version.replaceAll('.', '\\.')}`));
});

test('ABI mismatch produces an actionable rebuild message', () => {
  const error = Object.assign(new Error(
    'The module was compiled against a different Node.js version using\nNODE_MODULE_VERSION 137. This version of Node.js requires\nNODE_MODULE_VERSION 127.'
  ), { code: 'ERR_DLOPEN_FAILED' });
  const message = describeNativeFailure(error, 'v22.23.2', '127');
  assert.match(message, /ABI 137/);
  assert.match(message, /ABI 127/);
  assert.match(message, /npm rebuild better-sqlite3/);
});

test('other load failures point to a clean install', () => {
  assert.match(describeNativeFailure(new Error('boom'), 'v24.22.2', '137'), /npm ci/);
});

test('preflight reports a missing module without throwing', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-no-sqlite-'));
  try {
    const moduleDir = path.join(empty, 'node_modules', 'better-sqlite3');
    fs.mkdirSync(moduleDir, { recursive: true });
    fs.writeFileSync(path.join(moduleDir, 'package.json'), '{"exports":"./missing.js"}');
    assert.match(checkNativeModule(empty), /failed to load/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});
