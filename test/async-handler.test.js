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
