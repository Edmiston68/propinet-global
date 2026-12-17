const assert = require('node:assert/strict');
const { test } = require('node:test');
const asyncHandler = require('../src/async-handler');

test('async route failures are forwarded to Express error middleware', async () => {
  const expectedError = new Error('test failure');
  let receivedError;
  const route = asyncHandler(async () => {
    throw expectedError;
  });

  await route({}, {}, error => {
    receivedError = error;
  });

  assert.equal(receivedError, expectedError);
});

test('idle waits for all active handlers', async () => {
  let releaseFirst;
  let releaseSecond;
  const first = asyncHandler(() => new Promise(resolve => { releaseFirst = resolve; }))({}, {}, () => {});
  const second = asyncHandler(() => new Promise(resolve => { releaseSecond = resolve; }))({}, {}, () => {});
  let idle = false;
  const drained = asyncHandler.waitForIdle().then(() => { idle = true; });
  releaseFirst();
  await first;
  assert.equal(idle, false);
  releaseSecond();
  await Promise.all([second, drained]);
  assert.equal(idle, true);
});
