const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const { afterEach, test } = require('node:test');
const { original: stagingProviderErrors, testKey, testHash } = require('./fixtures/staging-email-provider');
const { assertStagingEmailRuntime } = require('../src/staging-email-isolation');
const testStagingEnvironment = {
  RENDER: 'true', RENDER_SERVICE_ID: 'srv-dcbn944ipgvc73fjjv1g',
  RENDER_GIT_BRANCH: 'release/staging-2026-12-01',
  NODE_OPTIONS: `--require=${path.resolve(__dirname, 'fixtures/staging-email-provider.js')}`
};

const deploymentMarkers = [
  'NETLIFY',
  'VERCEL',
  'AWS_LAMBDA_FUNCTION_NAME',
  'AWS_EXECUTION_ENV',
  'K_SERVICE',
  'DYNO',
  'RENDER',
  'FLY_APP_NAME',
  'RAILWAY_ENVIRONMENT',
  'WEBSITE_INSTANCE_ID',
  'DIGITALOCEAN_APP_PLATFORM'
];
const previousRuntimeEnvironment = new Map(
  ['NODE_ENV', 'PROPINET_LOCAL_DEVELOPMENT', 'HOST', ...deploymentMarkers]
    .map(name => [name, process.env[name]])
);
let notifications;
try {
  process.env.NODE_ENV = 'development';
  process.env.PROPINET_LOCAL_DEVELOPMENT = 'true';
  process.env.HOST = '127.0.0.1';
  for (const marker of deploymentMarkers) delete process.env[marker];
  notifications = require('../src/notifications');
} finally {
  for (const [name, value] of previousRuntimeEnvironment) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

const providerEnvironment = [
  'RESEND_API_KEY',
  'EMAIL_FROM',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_FROM_NUMBER',
  'PUBLIC_SITE_URL'
];
const previousEnvironment = new Map(
  providerEnvironment.map((name) => [name, process.env[name]])
);
const originalFetch = global.fetch;
const originalConsoleError = console.error;

afterEach(() => {
  for (const [name, value] of previousEnvironment) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  global.fetch = originalFetch;
  console.error = originalConsoleError;
});

const disableProviders = () => {
  for (const name of providerEnvironment) delete process.env[name];
};

const configureEmail = () => {
  process.env.RESEND_API_KEY = 'synthetic-resend-api-key-for-tests';
  process.env.EMAIL_FROM = 'Propinet Test <notifications@example.test>';
};

const configureSms = () => {
  process.env.TWILIO_ACCOUNT_SID = `AC${'a'.repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = 'synthetic-twilio-auth-token';
  process.env.TWILIO_FROM_NUMBER = '+15005550006';
};

const enquiry = {
  listing: {
    title: 'Test listing',
    location: 'Test City',
    contact_phone: '08012345678',
    is_sample: 0
  },
  ownerEmail: 'owner@example.test',
  sender: { name: 'Test Buyer', email: 'buyer@example.test' },
  message: 'Please arrange a viewing.'
};

test('development can run without notification credentials and reports disabled providers', async () => {
  disableProviders();
  global.fetch = async () => {
    throw new Error('Provider request should not be made');
  };

  assert.deepEqual(notifications.getNotificationStatus(), {
    emailConfigured: false,
    smsConfigured: false
  });
  const results = await notifications.sendEnquiryNotifications(enquiry);
  assert.deepEqual(results.map(({ channel, status }) => [channel, status]), [
    ['email', 'disabled'],
    ['email', 'disabled'],
    ['sms', 'disabled']
  ]);
  assert.match(notifications.notificationSummary('Enquiry saved.', results), /Email notification not configured/);
  assert.match(notifications.notificationSummary('Enquiry saved.', results), /SMS notification not configured/);
});

test('checked-in environment placeholders are not treated as provider credentials', () => {
  process.env.RESEND_API_KEY = 'replace-with-your-resend-api-key';
  process.env.EMAIL_FROM = 'Propinet Global <notifications@your-verified-domain.com>';
  process.env.TWILIO_ACCOUNT_SID = 'replace-with-your-twilio-account-sid';
  process.env.TWILIO_AUTH_TOKEN = 'replace-with-your-twilio-auth-token';
  process.env.TWILIO_FROM_NUMBER = 'replace-with-your-twilio-sender-number-in-e164-format';

  assert.deepEqual(notifications.getNotificationStatus(), {
    emailConfigured: false,
    smsConfigured: false
  });
});

test('Resend receives enquiry emails without exposing credentials in the result', async () => {
  disableProviders();
  configureEmail();
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: true, status: 200 };
  };

  const results = await notifications.sendEnquiryNotifications(enquiry);
  assert.deepEqual(results.slice(0, 2), [
    { channel: 'email', status: 'sent' },
    { channel: 'email', status: 'sent' }
  ]);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(({ url }) => url === 'https://api.resend.com/emails'));
  assert.ok(requests.every(({ options }) => options.headers.Authorization === 'Bearer synthetic-resend-api-key-for-tests'));
  const emails = requests.map(({ options }) => JSON.parse(options.body));
  assert.deepEqual(emails.map(({ to }) => to), [['owner@example.test'], ['buyer@example.test']]);
  assert.ok(emails.some(({ text }) => text.includes('Please arrange a viewing.')));
  assert.equal(JSON.stringify(results).includes('synthetic-resend-api-key-for-tests'), false);
});

test('recovery alert uses the configured staging recipient and surfaces provider failure', async () => {
  disableProviders();
  configureEmail();
  const { sendBackupAlert } = require('../scripts/backup-alert');
  let payload;
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return { ok: true, status: 200 };
  };
  await sendBackupAlert('sqlite_backup_failed', 'operator@example.test');
  assert.deepEqual(payload.to, ['operator@example.test']);
  assert.match(payload.text, /sqlite_backup_failed/);
  global.fetch = async () => ({ ok: false, status: 503 });
  console.error = () => {};
  await assert.rejects(sendBackupAlert('sqlite_backup_failed', 'operator@example.test'), /delivery failed/);
});

test('notification providers reject redirects instead of reporting false delivery', async () => {
  disableProviders();
  configureEmail();
  configureSms();
  const { sendBackupAlert } = require('../scripts/backup-alert');
  let redirectedRequests = 0;
  const server = http.createServer((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(307, { Location: '/unexpected' });
      response.end();
    } else {
      redirectedRequests += 1;
      response.writeHead(200);
      response.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  global.fetch = (_url, options) => originalFetch(`http://127.0.0.1:${server.address().port}/redirect`, options);
  console.error = () => {};
  try {
    await assert.rejects(sendBackupAlert('sqlite_backup_failed', 'operator@example.test'), /delivery failed/);
    const results = await notifications.sendEnquiryNotifications(enquiry);
    assert.ok(results.every(result => result.status === 'failed'));
    assert.equal(redirectedRequests, 0);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('Twilio receives normalized E.164 SMS requests', async () => {
  disableProviders();
  configureSms();
  let request;
  global.fetch = async (url, options) => {
    request = { url, options };
    return { ok: true, status: 201 };
  };

  const result = await notifications.sendEnquiryNotifications(enquiry);
  assert.deepEqual(result[2], { channel: 'sms', status: 'sent' });
  assert.equal(
    request.url,
    `https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`
  );
  assert.equal(
    request.options.headers.Authorization,
    `Basic ${Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:synthetic-twilio-auth-token`).toString('base64')}`
  );
  const form = new URLSearchParams(request.options.body);
  assert.equal(form.get('From'), '+15005550006');
  assert.equal(form.get('To'), '+2348012345678');
  assert.match(form.get('Body'), /Test listing/);
});

test('provider failures are reported without returning provider response contents', async () => {
  disableProviders();
  configureEmail();
  global.fetch = async () => ({
    ok: false,
    status: 401,
    text: async () => 'sensitive provider response'
  });
  console.error = () => {};

  const [result] = await notifications.sendEnquiryNotifications(enquiry);
  assert.deepEqual(result, {
    channel: 'email',
    status: 'failed',
    reason: 'provider_request_failed'
  });
});

test('password reset email uses a configured trusted origin and never logs token on failure', async () => {
  disableProviders();
  const token = 'a'.repeat(64);
  let calls = 0;
  global.fetch = async (_url, options) => {
    calls += 1;
    const body = JSON.parse(options.body);
    assert.deepEqual(body.to, ['user@example.test']);
    assert.match(body.text, new RegExp(`https://accounts.example.test/#reset=${token}`));
    return { ok: true, status: 200 };
  };
  assert.equal((await notifications.sendPasswordResetEmail({ email: 'user@example.test', token })).status, 'disabled');
  configureEmail();
  process.env.PUBLIC_SITE_URL = 'https://accounts.example.test/path';
  const logs = [];
  console.error = (...args) => logs.push(args.join(' '));
  assert.equal((await notifications.sendPasswordResetEmail({ email: 'user@example.test', token })).status, 'skipped');
  assert.equal(calls, 0);
  process.env.PUBLIC_SITE_URL = 'https://accounts.example.test';
  assert.equal((await notifications.sendPasswordResetEmail({ email: 'user@example.test', token })).status, 'sent');
  assert.equal(calls, 1);
  global.fetch = async () => { throw new Error(`sensitive ${token}`); };
  assert.equal((await notifications.sendPasswordResetEmail({ email: 'user@example.test', token })).status, 'failed');
  assert.equal(logs.join(' ').includes(token), false);
});

test('sample listings never send provider messages and phone numbers are normalized safely', async () => {
  configureEmail();
  configureSms();
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return { ok: true, status: 200 };
  };

  const results = await notifications.sendEnquiryNotifications({
    ...enquiry,
    listing: { ...enquiry.listing, is_sample: 1 }
  });
  assert.deepEqual(results.map(({ status }) => status), ['skipped', 'skipped']);
  assert.equal(calls, 0);
  assert.equal(notifications.normalizePhoneNumber('0801 234-5678'), '+2348012345678');
  assert.equal(notifications.normalizePhoneNumber('not a phone'), null);
});

test('production requires configured notification providers and a deliverable admin address', () => {
  const root = process.cwd();
  const baseEnvironment = {
    ...process.env,
    NODE_ENV: 'production',
    ADMIN_EMAIL: 'admin@propinet.test',
    EMAIL_FROM: 'Propinet <noreply@propinet.test>',
    RESEND_API_KEY: 're_test_key',
    TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
    TWILIO_AUTH_TOKEN: 'unit-test-token',
    TWILIO_FROM_NUMBER: '+15005550006'
  };

  const missingSms = spawnSync(
    process.execPath,
    ['-e', "require('./src/notifications')"],
    { cwd: root, env: { ...baseEnvironment, TWILIO_AUTH_TOKEN: '' }, encoding: 'utf8' }
  );
  assert.notEqual(missingSms.status, 0);
  assert.match(missingSms.stderr, /TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER/);

  const placeholderAdmin = spawnSync(
    process.execPath,
    ['-e', "require('./src/notifications')"],
    { cwd: root, env: { ...baseEnvironment, ADMIN_EMAIL: 'admin@your-domain.com' }, encoding: 'utf8' }
  );
  assert.notEqual(placeholderAdmin.status, 0);
  assert.match(placeholderAdmin.stderr, /deliverable ADMIN_EMAIL/);

  const configured = spawnSync(
    process.execPath,
    ['-e', "require('./src/notifications')"],
    { cwd: root, env: baseEnvironment, encoding: 'utf8' }
  );
  assert.equal(configured.status, 0, configured.stderr);
  assert.equal(
    Object.hasOwn(baseEnvironment, 'STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED'),
    false
  );
  assert.equal(baseEnvironment.STAGING_EMAIL_ONLY, undefined);
});

test('staging email-only mode requires closed customer gates and never sends SMS', () => {
  const env = {
    PATH: process.env.PATH, NODE_ENV: 'production', ...testStagingEnvironment,
    ADMIN_EMAIL: 'admin@propinet.test', RESEND_API_KEY: testKey,
    EMAIL_FROM: 'noreply@mail.staging.propinetglobal.com', STAGING_EMAIL_ONLY: 'true',
    STAGING_EMAIL_ALLOWLIST: 'admin@propinet.test',
    STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED: 'true',
    AUTHENTICATION_ENABLED: 'false', MARKETPLACE_ENABLED: 'false',
    ENQUIRIES_ENABLED: 'false', PAYMENTS_ENABLED: 'false'
  };
  const script = `
    const notifications = require('./src/notifications');
    global.fetch = async url => { if (url.includes('twilio')) throw new Error('SMS must not be sent'); return { ok: true }; };
    notifications.sendEnquiryNotifications({ listing: { title: 'test', location: 'test', contact_phone: '+15005550006' },
      ownerEmail: '', sender: {}, message: 'test' }).then(result => {
      if (result.find(item => item.channel === 'sms').status !== 'disabled') process.exitCode = 1;
    });
  `;
  const configuredTwilio = { TWILIO_ACCOUNT_SID: 'test-sid', TWILIO_AUTH_TOKEN: 'test-token', TWILIO_FROM_NUMBER: '+15005550006' };
  for (const extra of [{}, configuredTwilio]) {
    const result = spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), env: { ...env, ...extra }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  for (const name of ['AUTHENTICATION_ENABLED', 'MARKETPLACE_ENABLED', 'ENQUIRIES_ENABLED', 'PAYMENTS_ENABLED']) {
    for (const value of ['true', undefined]) {
      const testEnv = { ...env };
      if (value === undefined) delete testEnv[name];
      else testEnv[name] = value;
      const result = spawnSync(process.execPath, ['-e', "require('./src/notifications')"], {
        cwd: process.cwd(), env: testEnv, encoding: 'utf8'
      });
      assert.notEqual(result.status, 0, `${name}=${value} must be rejected`);
      assert.match(result.stderr, /features explicitly disabled/);
    }
  }
  const missingEmail = spawnSync(process.execPath, ['-e', "require('./src/notifications')"], {
    cwd: process.cwd(), env: { ...env, RESEND_API_KEY: '' }, encoding: 'utf8'
  });
  assert.notEqual(missingEmail.status, 0);
  assert.match(missingEmail.stderr, /RESEND_API_KEY and EMAIL_FROM/);
  const missingIsolationApproval = spawnSync(
    process.execPath,
    ['-e', "require('./src/notifications')"],
    {
      cwd: process.cwd(),
      env: { ...env, STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED: '' },
      encoding: 'utf8'
    }
  );
  assert.notEqual(missingIsolationApproval.status, 0);
  assert.match(missingIsolationApproval.stderr, /STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED=true/);
  const missingAllowlist = spawnSync(
    process.execPath,
    ['-e', "require('./src/notifications')"],
    {
      cwd: process.cwd(),
      env: { ...env, STAGING_EMAIL_ALLOWLIST: '' },
      encoding: 'utf8'
    }
  );
  assert.notEqual(missingAllowlist.status, 0);
  assert.match(missingAllowlist.stderr, /STAGING_EMAIL_ALLOWLIST/);
  const multipleRecipients = spawnSync(
    process.execPath,
    ['-e', "require('./src/notifications')"],
    {
      cwd: process.cwd(),
      env: { ...env, STAGING_EMAIL_ALLOWLIST: 'admin@propinet.test,other@propinet.test' },
      encoding: 'utf8'
    }
  );
  assert.notEqual(multipleRecipients.status, 0);
  assert.match(multipleRecipients.stderr, /STAGING_EMAIL_ALLOWLIST/);
});

test('staging email-only mode sends only to exact allowlisted recipients', async () => {
  const previous = new Map(
    ['STAGING_EMAIL_ONLY', 'STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED',
      'STAGING_EMAIL_ALLOWLIST', 'AUTHENTICATION_ENABLED', 'MARKETPLACE_ENABLED',
      'ENQUIRIES_ENABLED', 'PAYMENTS_ENABLED', 'RENDER', 'RENDER_SERVICE_ID', 'RENDER_GIT_BRANCH']
      .map(name => [name, process.env[name]])
  );
  configureEmail();
  process.env.RESEND_API_KEY = testKey;
  process.env.EMAIL_FROM = 'noreply@mail.staging.propinetglobal.com';
  for (const name of ['RENDER', 'RENDER_SERVICE_ID', 'RENDER_GIT_BRANCH']) {
    process.env[name] = testStagingEnvironment[name];
  }
  process.env.STAGING_EMAIL_ONLY = 'true';
  process.env.STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED = 'true';
  process.env.STAGING_EMAIL_ALLOWLIST = 'operator@example.test';
  process.env.AUTHENTICATION_ENABLED = 'false';
  process.env.MARKETPLACE_ENABLED = 'false';
  process.env.ENQUIRIES_ENABLED = 'false';
  process.env.PAYMENTS_ENABLED = 'false';
  let calls = 0;
  global.fetch = async () => { calls += 1; return { ok: true, status: 200 }; };
  try {
    const sent = await notifications.sendUserEmailNotification({
      email: 'OPERATOR@example.test', subject: 'test', text: 'test'
    });
    const blocked = await notifications.sendUserEmailNotification({
      email: 'customer@example.test', subject: 'test', text: 'test'
    });
    assert.deepEqual(sent, { channel: 'email', status: 'sent' });
    assert.deepEqual(blocked, {
      channel: 'email', status: 'skipped', reason: 'recipient_not_allowed'
    });
    assert.equal(calls, 1);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('staging provider requires a reviewed key, exact sender domain and approved runtime', () => {
  const environment = {
    ...testStagingEnvironment, STAGING_EMAIL_ONLY: 'true',
    RESEND_API_KEY: testKey, EMAIL_FROM: 'Staging <notifications@mail.staging.propinetglobal.com>'
  };
  assert.deepEqual(stagingProviderErrors(environment), [
    'RESEND_API_KEY must match an independently reviewed staging-only key'
  ]);
  assert.deepEqual(stagingProviderErrors(environment, [testHash]), []);
  for (const sender of [
    'noreply@propinetglobal.com',
    'noreply@mail.staging.propinetglobal.com.evil.test',
    'noreply@mail.staging.propinetglobal.com>',
    'Staging <noreply@mail.staging.propinetglobal.com'
  ]) {
    assert.ok(stagingProviderErrors({ ...environment, EMAIL_FROM: sender }, [testHash]).length);
  }
  for (const key of ['', 're_different_key', `${testKey}\n`]) {
    assert.ok(stagingProviderErrors({ ...environment, RESEND_API_KEY: key }, [testHash]).length);
  }
  assert.doesNotThrow(() => assertStagingEmailRuntime(environment));
  for (const [name, value] of [
    ['RENDER', 'false'], ['RENDER_SERVICE_ID', 'srv-production'],
    ['RENDER_GIT_BRANCH', 'main'], ['STAGING_EMAIL_ONLY', 'false']
  ]) {
    assert.throws(() => assertStagingEmailRuntime({ ...environment, [name]: value }), /approved Render service/);
  }
});

test('real staging startup fails closed without a reviewed key or email-only mode', () => {
  const env = {
    PATH: process.env.PATH, NODE_ENV: 'production',
    RENDER: 'true', RENDER_SERVICE_ID: 'srv-dcbn944ipgvc73fjjv1g',
    RENDER_GIT_BRANCH: 'release/staging-2026-12-01',
    ADMIN_EMAIL: 'admin@propinet.test', RESEND_API_KEY: testKey,
    EMAIL_FROM: 'noreply@mail.staging.propinetglobal.com',
    STAGING_EMAIL_ONLY: 'true', STAGING_EMAIL_ALLOWLIST: 'admin@propinet.test',
    STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED: 'true',
    AUTHENTICATION_ENABLED: 'false', MARKETPLACE_ENABLED: 'false',
    ENQUIRIES_ENABLED: 'false', PAYMENTS_ENABLED: 'false'
  };
  for (const [extra, expected] of [
    [{}, /independently reviewed staging-only key/],
    [{ STAGING_EMAIL_ONLY: 'false' }, /approved Render service/],
    [{ RENDER_SERVICE_ID: 'srv-production' }, /approved Render service/]
  ]) {
    const result = spawnSync(process.execPath, ['-e', "require('./src/notifications')"], {
      cwd: process.cwd(), env: { ...env, ...extra }, encoding: 'utf8'
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, new RegExp(testKey));
  }
});

test('deployment markers enforce production notification requirements', () => {
  const result = spawnSync(
    process.execPath,
    ['-e', "require('./src/notifications')"],
    {
      cwd: process.cwd(),
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'development',
        NETLIFY: 'true'
      },
      encoding: 'utf8'
    }
  );

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Production requires notification configuration/);
});
