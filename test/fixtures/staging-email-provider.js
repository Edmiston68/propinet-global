const { createHash } = require('node:crypto');
const isolation = require('../../src/staging-email-isolation');

const original = isolation.stagingEmailProviderErrors;
const testKey = 're_test';
const testHash = createHash('sha256').update(testKey).digest('hex');
isolation.stagingEmailProviderErrors = environment => original(environment, [testHash]);

module.exports = { original, testKey, testHash };
