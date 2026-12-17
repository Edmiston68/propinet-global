const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const { parseOrigin, verifyReadyDeployment } = require('../scripts/verify-staging-deployment');
const { validateAgeRecipient } = require('../src/runtime-environment');
const {
  triggerAndWait,
  triggerAndVerify,
  validateStagingEnvironment
} = require('../scripts/trigger-staging-deployment');

const workflowPath = path.resolve(__dirname, '../.github/workflows/staging-deploy.yml');
const workflow = fs.readFileSync(workflowPath, 'utf8');
const blueprint = fs.readFileSync(path.resolve(__dirname, '../deployment/render.staging.template.yaml'), 'utf8');
const approved = {
  expectedServiceId: 'srv-123',
  expectedOwnerId: 'tea-123',
  expectedOrigin: 'https://staging.example.test',
  expectedFrontendOrigin: 'https://frontend.example.test',
  checkAgeRecipient: () => {}
};
const stagingService = {
  id: 'srv-123', ownerId: 'tea-123', name: 'propinet-global-staging-1208',
  repo: 'https://github.com/Edmiston68/propinet-global', rootDir: '',
  type: 'web_service', branch: 'release/staging-2026-12-01', autoDeploy: 'no', autoDeployTrigger: 'off',
  serviceDetails: {
    url: approved.expectedOrigin,
    runtime: 'docker',
    healthCheckPath: '/api/ready',
    numInstances: 1,
    disk: { mountPath: '/app/data', sizeGB: 1 }
  }
};
const stagingVariables = Object.entries({
  NODE_ENV: 'production', DATABASE_BACKEND: 'sqlite', DATABASE_PATH: '/app/data/propinet.db',
  REQUIRED_SQLITE_MOUNT_PATH: '/app/data', STAGING_BACKUP_ENABLED: 'true',
  STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
  BACKUP_DIR: '/app/data/backups', BACKUP_ALERT_COMMAND: '/app/scripts/backup-alert.js',
  BACKUP_ALERT_STATE_DIR: '/app/data/backups',
  STAGING_EMAIL_ONLY: 'true',
  STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED: 'true',
  STAGING_EMAIL_ALLOWLIST: 'admin@staging.example.test',
  AUTHENTICATION_ENABLED: 'false', MARKETPLACE_ENABLED: 'false', ENQUIRIES_ENABLED: 'false',
  PAYMENTS_ENABLED: 'false', PAYMENTS_COMPLIANCE_APPROVED: 'false',
  PAYMENTS_VERIFICATION_TESTED: 'false', INVESTMENT_FEES_COMPLIANCE_APPROVED: 'false',
  JWT_SECRET: 'synthetic-unique-staging-secret-for-tests',
  ADMIN_EMAIL: 'admin@staging.example.test',
  ADMIN_PASSWORD: 'synthetic-staging-password',
  CORS_ORIGIN: 'https://frontend.example.test',
  RESEND_API_KEY: 'synthetic-resend-key',
  EMAIL_FROM: 'Propinet Staging <staging@example.test>',
  BACKUP_AGE_RECIPIENT: 'age1synthetic',
  BACKUP_ALERT_EMAIL: 'admin@staging.example.test',
  R2_ENDPOINT: `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`,
  R2_BUCKET_NAME: 'propinet-staging',
  R2_BACKUP_PREFIX: 'staging/backups',
  R2_ACCESS_KEY_ID: 'synthetic-access-key',
  R2_SECRET_ACCESS_KEY: 'synthetic-secret-key'
}).map(([key, value]) => ({ envVar: { key, value } }));
const preflightResponse = url => String(url).includes('/env-vars?')
  ? Response.json(stagingVariables) : String(url).includes('/env-groups?')
    ? Response.json([]) : Response.json(stagingService);

test('staging deployment workflow is manual and restricted to the release branch', () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /\n\s*push:/);
  assert.doesNotMatch(workflow, /\n\s*workflow_run:/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/release\/staging-2026-12-01'/);
  assert.match(workflow, /environment: staging/);
  assert.match(workflow, /DEPLOY-STAGING/);
  assert.match(workflow, /test "\$CONFIRMATION" = "DEPLOY-STAGING"/);
  assert.doesNotMatch(workflow, /test "\$\{\{ inputs\.confirmation \}\}"/);
});

test('email-only staging blueprint does not prompt for Twilio credentials', () => {
  assert.doesNotMatch(blueprint, /key:\s*TWILIO_(?:ACCOUNT_SID|AUTH_TOKEN|FROM_NUMBER)\b/);
});

test('email-only staging blueprint explicitly disables customer and payment flags', () => {
  for (const name of ['AUTHENTICATION_ENABLED', 'MARKETPLACE_ENABLED', 'ENQUIRIES_ENABLED', 'PAYMENTS_ENABLED']) {
    assert.match(blueprint, new RegExp(`- key: ${name}\\s+value: "false"(?:\\s|$)`));
  }
  assert.match(blueprint, /- key: STAGING_EMAIL_ONLY\s+value: "true"(?:\s|$)/);
});

test('staging deployment workflow gates on exact-release CI and keeps Render auto deploy off', () => {
  assert.match(workflow, /head_sha=\$\{EXPECTED_SHA\}/);
  assert.match(workflow, /\.github\/workflows\/ci\.yml/);
  assert.match(workflow, /conclusion == \\"success\\"/);
  assert.match(workflow, /PAYMENTS_ENABLED/);
  assert.match(workflow, /numInstances/);
  assert.match(workflow, /git ls-remote origin refs\/heads\/release\/staging-2026-12-01/);
  assert.match(workflow, /rollback_sha:/);
  assert.match(workflow, /ROLLBACK_SHA/);
  assert.match(workflow, /no automatic rollback/);
  assert.match(workflow, /trigger-staging-deployment\.js/);
  assert.match(workflow, /propinet-global-staging-1208/);
  assert.match(workflow, /STAGING_FRONTEND_ORIGIN/);
  assert.match(workflow, /apt-get install -y age/);
});

test('deployment trigger rejects missing staging approval before making requests', async () => {
  let requests = 0;
  await assert.rejects(triggerAndWait({
    hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
    apiKey: 'synthetic-api-key',
    sha: 'a'.repeat(40),
    fetchImpl: async () => { requests += 1; throw new Error('unexpected request'); }
  }), /approved staging/);
  assert.equal(requests, 0);
});

test('deployment trigger rejects the production API origin before making requests', async () => {
  for (const origin of [
    'https://api.propinetglobal.com', 'https://API.PROPINETGLOBAL.COM.:8443',
    'https://propinetglobal.com:8443', 'https://www.propinetglobal.com.',
    'https://PROPINETGLOBALCOM.NETLIFY.APP.:8443'
  ]) {
    for (const field of ['expectedOrigin', 'expectedFrontendOrigin']) {
      let requests = 0;
      await assert.rejects(triggerAndWait({
        hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
        apiKey: 'synthetic-api-key',
        sha: 'a'.repeat(40),
        ...approved,
        [field]: origin,
        fetchImpl: async () => { requests += 1; throw new Error('unexpected request'); }
      }), /production API hostname/);
      assert.equal(requests, 0);
    }
  }
});

test('standalone staging verification rejects production origins before making requests', async () => {
  for (const [origin, frontendOrigin] of [
    ['https://api.propinetglobal.com.:8443', approved.expectedFrontendOrigin],
    [approved.expectedOrigin, 'https://www.propinetglobal.com:8443'],
    [approved.expectedOrigin, 'https://propinetglobalcom.netlify.app']
  ]) {
    let requests = 0;
    await assert.rejects(verifyReadyDeployment({
      origin, frontendOrigin, attempts: 1,
      fetchImpl: async () => { requests += 1; throw new Error('unexpected request'); }
    }));
    assert.equal(requests, 0);
  }
});

test('deployment trigger pins the approved commit and waits for that deploy to become live', async () => {
  const sha = 'a'.repeat(40);
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    if (String(url).includes('/env-groups?')) {
      return Response.json([{ ownerId: 'tea-123', serviceLinks: [{ id: 'srv-other' }] }]);
    }
    if (requests.length <= 3) return preflightResponse(url);
    if (requests.length === 4) return Response.json({ deploy: { id: 'dep-123' } });
    return Response.json({
      id: 'dep-123', commit: { id: sha }, status: requests.length === 5 ? 'build_in_progress' : 'live'
    });
  };
  const result = await triggerAndWait({
    hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
    apiKey: 'synthetic-api-key', sha, ...approved, fetchImpl, sleep: async () => {}
  });
  assert.equal(new URL(requests[3].url).searchParams.get('ref'), sha);
  assert.equal(requests[3].options.method, 'POST');
  assert.equal(requests[4].url, 'https://api.render.com/v1/services/srv-123/deploys/dep-123');
  assert.deepEqual(result, { deployId: 'dep-123', sha });
});

test('deployment trigger rejects linked, incomplete or inaccessible environment groups before POST', async () => {
  for (const groups of [
    [{ ownerId: 'tea-123', serviceLinks: [{ id: 'srv-123' }] }],
    [{ ownerId: 'tea-123' }],
    [{ ownerId: 'tea-other', serviceLinks: [] }],
    Array.from({ length: 100 }, () => ({ ownerId: 'tea-123', serviceLinks: [] })),
    null
  ]) {
    let posts = 0;
    await assert.rejects(triggerAndWait({
      hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
      apiKey: 'test', sha: 'a'.repeat(40), ...approved,
      fetchImpl: async (url, request = {}) => {
        if (request.method === 'POST') posts += 1;
        if (String(url).includes('/env-groups?')) {
          return groups === null ? new Response(null, { status: 403 }) : Response.json(groups);
        }
        return preflightResponse(url);
      }
    }), /preflight failed/);
    assert.equal(posts, 0);
  }
});

test('deployment trigger refuses ambiguous, wrong-commit or failed deployments', async () => {
  const sha = 'a'.repeat(40);
  const options = { hook: 'https://api.render.com/deploy/srv-123?key=synthetic', apiKey: 'test', sha, ...approved, attempts: 1 };
  await assert.rejects(triggerAndWait({
    ...options, fetchImpl: async (url, request = {}) => request.method === 'POST'
      ? new Response(null, { status: 202 }) : preflightResponse(url)
  }), /queued.*dashboard/);
  for (const deployment of [
    { id: 'dep-123', status: 'live', commit: { id: 'b'.repeat(40) } },
    { id: 'dep-123', status: 'live' },
    { id: 'dep-123', status: 'build_failed', commit: { id: sha } }
  ]) {
    await assert.rejects(triggerAndWait({
      ...options,
      fetchImpl: async (url, request = {}) => request.method === 'POST'
        ? Response.json({ deploy: { id: 'dep-123' } })
        : String(url).includes('/deploys/') ? Response.json(deployment) : preflightResponse(url)
    }));
  }
  await assert.rejects(triggerAndWait({ ...options, hook: `${options.hook}&ref=other` }), /Valid Render hook/);
});

test('deployment trigger rejects mismatched service and unsafe live configuration before POST', async () => {
  const options = { hook: 'https://api.render.com/deploy/srv-123?key=synthetic', apiKey: 'test',
    sha: 'a'.repeat(40), ...approved, attempts: 1 };
  for (const variation of [
    { hook: 'https://api.render.com/deploy/srv-456?key=synthetic' },
    { service: null },
    { service: { ...stagingService, id: 'srv-other' } },
    { service: { ...stagingService, ownerId: 'tea-other' } },
    { service: { ...stagingService, name: 'other-service' } },
    { service: { ...stagingService, name: 'propinet-global-api-staging' } },
    { service: { ...stagingService, repo: 'https://github.com/other/propinet-global' } },
    { service: { ...stagingService, repo: undefined } },
    { service: { ...stagingService, rootDir: 'other' } },
    { service: { ...stagingService, autoDeploy: 'yes' } },
    { service: { ...stagingService, serviceDetails: { ...stagingService.serviceDetails, runtime: 'node' } } },
    { service: { ...stagingService, serviceDetails: { ...stagingService.serviceDetails, autoscaling: { enabled: true } } } },
    { service: { ...stagingService, serviceDetails: { ...stagingService.serviceDetails, autoscaling: {} } } },
    { service: { ...stagingService, serviceDetails: { ...stagingService.serviceDetails, disk: null } } },
    { service: { ...stagingService, serviceDetails: { url: 'https://other.example.test' } } },
    { variables: stagingVariables.map(item => item.envVar.key === 'PAYMENTS_ENABLED'
      ? { envVar: { key: 'PAYMENTS_ENABLED', value: 'true' } } : item) },
    { variables: [...stagingVariables, { envVar: { key: 'DATABASE_URL', value: 'synthetic' } }] },
    { variables: stagingVariables.filter(item => item.envVar.key !== 'CORS_ORIGIN') },
    { variables: stagingVariables.filter(item => item.envVar.key !== 'R2_BUCKET_NAME') }
  ]) {
    let posts = 0;
    await assert.rejects(triggerAndWait({ ...options, ...variation, fetchImpl: async (url, request = {}) => {
      if (request.method === 'POST') posts += 1;
      return Response.json(String(url).includes('/env-vars?')
        ? variation.variables || stagingVariables : ('service' in variation ? variation.service : stagingService));
    } }));
    assert.equal(posts, 0);
  }
});

test('deployment trigger rejects an invalid age recipient before POST', async () => {
  let posts = 0;
  await assert.rejects(triggerAndWait({
    hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
    apiKey: 'test', sha: 'a'.repeat(40), ...approved,
    checkAgeRecipient: () => { throw new Error('invalid recipient'); },
    fetchImpl: async (url, request = {}) => {
      if (request.method === 'POST') posts += 1;
      return preflightResponse(url);
    }
  }), /BACKUP_AGE_RECIPIENT/);
  assert.equal(posts, 0);
});

test('age recipient validation fails closed when age is unavailable', () => {
  const result = spawnSync(process.execPath, ['-e', `
    const { validateAgeRecipient } = require('./src/runtime-environment');
    validateAgeRecipient('age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p');
  `], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, PATH: '' }, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /working age executable and valid public recipient/);
});

const ageAvailable = spawnSync('age', ['--version'], { stdio: 'ignore' }).status === 0;
if (process.env.REQUIRE_AGE_TESTS === 'true' && !ageAvailable) {
  throw new Error('REQUIRE_AGE_TESTS=true requires age.');
}
test('age recipient validation uses the real executable and rejects invalid recipients', { skip: !ageAvailable }, async () => {
  const validRecipient = 'age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p';
  assert.doesNotThrow(() => validateAgeRecipient(validRecipient));
  assert.throws(() => validateAgeRecipient('age1invalid'), /valid public recipient/);
  for (const [recipient, expectedPosts] of [['age1invalid', 0], [validRecipient, 1]]) {
    let posts = 0;
    await assert.rejects(triggerAndWait({
      hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
      apiKey: 'test', sha: 'a'.repeat(40), ...approved,
      checkAgeRecipient: validateAgeRecipient,
      fetchImpl: async (url, request = {}) => {
        if (request.method === 'POST') {
          posts += 1;
          return new Response(null, { status: 202 });
        }
        if (String(url).includes('/env-vars?')) {
          return Response.json(stagingVariables.map(item => item.envVar.key === 'BACKUP_AGE_RECIPIENT'
            ? { envVar: { key: 'BACKUP_AGE_RECIPIENT', value: recipient } } : item));
        }
        return preflightResponse(url);
      }
    }), expectedPosts ? /queued.*dashboard/ : /BACKUP_AGE_RECIPIENT/);
    assert.equal(posts, expectedPosts);
  }
});

test('staging environment preflight validates startup, backup and isolation settings without values', () => {
  const valid = new Map(stagingVariables.map(({ envVar }) => [envVar.key, envVar.value]));
  assert.doesNotThrow(() => validateStagingEnvironment(
    valid,
    approved.expectedOrigin,
    approved.expectedFrontendOrigin
  ));
  const sameOrigin = new Map(valid);
  sameOrigin.set('CORS_ORIGIN', approved.expectedOrigin);
  sameOrigin.set('PUBLIC_SITE_URL', approved.expectedOrigin);
  assert.doesNotThrow(() => validateStagingEnvironment(
    sameOrigin,
    approved.expectedOrigin,
    approved.expectedOrigin
  ));
  for (const [name, value] of [
    ['JWT_SECRET', 'replace-with-placeholder'],
    ['CORS_ORIGIN', 'http://frontend.example.test'],
    ['ADMIN_PASSWORD', 'short'],
    ['STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED', 'false'],
    ['STAGING_EMAIL_ALLOWLIST', 'other@example.test'],
    ['STAGING_EMAIL_ALLOWLIST', 'admin@staging.example.test,other@example.test'],
    ['RESEND_API_KEY', 'replace-with-resend'],
    ['DATABASE_PATH', ':memory:'],
    ['BACKUP_DIR', '/tmp/backups'],
    ['STAGING_BACKUP_R2_WRITE_APPROVED', 'false'],
    ['BACKUP_AGE_RECIPIENT', 'invalid'],
    ['R2_ENDPOINT', 'http://example.test'],
    ['R2_BUCKET_NAME', 'INVALID_BUCKET'],
    ['R2_BACKUP_PREFIX', '../production']
  ]) {
    const invalid = new Map(valid);
    invalid.set(name, value);
    assert.throws(
      () => validateStagingEnvironment(
        invalid,
        approved.expectedOrigin,
        approved.expectedFrontendOrigin
      ),
      /invalid or missing settings/,
      name
    );
  }
  const wrongFrontend = new Map(valid);
  wrongFrontend.set('CORS_ORIGIN', 'https://production.example.test');
  assert.throws(
    () => validateStagingEnvironment(
      wrongFrontend,
      approved.expectedOrigin,
      approved.expectedFrontendOrigin
    ),
    /CORS_ORIGIN, STAGING_FRONTEND_ORIGIN/
  );
  const multipleFrontends = new Map(valid);
  multipleFrontends.set(
    'CORS_ORIGIN',
    `${approved.expectedFrontendOrigin},https://other-staging.example.test`
  );
  assert.throws(
    () => validateStagingEnvironment(
      multipleFrontends,
      approved.expectedOrigin,
      approved.expectedFrontendOrigin
    ),
    /CORS_ORIGIN, STAGING_FRONTEND_ORIGIN/
  );
  const productionFrontend = new Map(valid);
  productionFrontend.set('CORS_ORIGIN', 'https://propinetglobal.com');
  assert.throws(
    () => validateStagingEnvironment(
      productionFrontend,
      approved.expectedOrigin,
      'https://propinetglobal.com'
    ),
    /CORS_ORIGIN, STAGING_FRONTEND_ORIGIN/
  );
  const wrongSite = new Map(valid);
  wrongSite.set('PUBLIC_SITE_URL', 'https://other.example.test');
  assert.throws(
    () => validateStagingEnvironment(
      wrongSite,
      approved.expectedOrigin,
      approved.expectedFrontendOrigin
    ),
    /PUBLIC_SITE_URL/
  );
  for (const name of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']) {
    const placeholderCredential = new Map(valid);
    placeholderCredential.set(name, 'replace-with-secret');
    assert.throws(
      () => validateStagingEnvironment(
        placeholderCredential,
        approved.expectedOrigin,
        approved.expectedFrontendOrigin
      ),
      new RegExp(name)
    );
  }
});

test('staging verifier accepts the Render frontend and API on one origin', async () => {
  const origin = 'https://staging.example.test';
  const fetchImpl = async (url, options = {}) => {
    if (url.endsWith('/api-config.js')) {
      return new Response('window.PROPINET_API_BASE_URL = "";\n', { status: 200 });
    }
    if (options.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': origin,
          'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE',
          'access-control-allow-headers': 'Authorization,Content-Type'
        }
      });
    }
    if (url.endsWith('/api/launch-config')) {
      return Response.json({
        features: { authentication: false, marketplace: false, enquiries: false },
        investorGroups: { nonBinding: true }
      });
    }
    if (url.endsWith('/api/investment-opportunities')
      || url.endsWith('/api/monetization/advertisements')) {
      return Response.json({ feature: 'marketplace' }, { status: 503 });
    }
    if (url.endsWith('/api/monetization/catalog')) {
      return Response.json({
        payments: {
          enabled: false, complianceApproved: false,
          verificationTested: false, investmentFeesCompliant: false
        }
      });
    }
    if (url.endsWith('/api/monetization/webhooks/paystack')) {
      return Response.json({ message: 'disabled' }, { status: 503 });
    }
    return Response.json(
      url.endsWith('/api/ready')
        ? { ok: true, status: 'ready', service: 'propinet-global-api' }
        : { ok: true, service: 'propinet-global-api' },
      {
        headers: url.endsWith('/api/health')
          ? { 'access-control-allow-origin': origin }
          : {}
      }
    );
  };
  const result = await verifyReadyDeployment({
    origin, frontendOrigin: origin, fetchImpl, attempts: 1, delayMs: 0
  });
  assert.equal(result.origin, origin);
  assert.equal(result.frontendOrigin, origin);
});

test('successful candidate deployment is verified without redeployment', async () => {
  const sha = 'a'.repeat(40);
  let posts = 0;
  const restrictions = { features: { authentication: false, marketplace: false, enquiries: false } };
  const result = await triggerAndVerify({
    hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
    apiKey: 'test', sha, rollbackSha: 'b'.repeat(40), ...approved,
    fetchImpl: async (url, request = {}) => {
      if (request.method === 'POST') {
        posts += 1;
        return Response.json({ deploy: { id: 'dep-123' } });
      }
      if (String(url).includes('/deploys/')) {
        return Response.json({ id: 'dep-123', status: 'live', commit: { id: sha } });
      }
      return preflightResponse(url);
    },
    verify: async () => ({ restrictions })
  });
  assert.deepEqual(result, { deployId: 'dep-123', sha, verified: true, restrictions });
  assert.equal(posts, 1);
});

test('candidate verification failure stops without rollback or redeployment', async () => {
  const sha = 'a'.repeat(40);
  const rollbackSha = 'b'.repeat(40);
  const deployed = [];
  const verified = [];
  const fetchImpl = async (url, request = {}) => {
    const value = String(url);
    if (value.includes('/env-vars?')) return Response.json(stagingVariables);
    if (value.includes('/env-groups?')) return Response.json([]);
    if (value.includes('/deploys/')) {
      return Response.json({ id: new URL(value).pathname.split('/').at(-1),
        commit: { id: deployed.at(-1) }, status: 'live' });
    }
    if (request.method === 'POST') {
      deployed.push(new URL(value).searchParams.get('ref'));
      return Response.json({ deploy: { id: `dep-${deployed.length}` } });
    }
    return Response.json(stagingService);
  };
  const verify = async options => {
    verified.push(options);
    throw new Error('candidate controls failed');
  };
  await assert.rejects(triggerAndVerify({
    hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
    apiKey: 'test', sha, rollbackSha, ...approved, fetchImpl,
    verify, verificationAttempts: 1, verificationDelayMs: 0, sleep: async () => {}
  }), error => {
    assert.match(error.message, /candidate may remain live.*No automatic rollback or redeployment/);
    assert.match(error.cause.message, /candidate controls failed/);
    return true;
  });
  assert.deepEqual(deployed, [sha]);
  assert.equal(verified.length, 1);
  assert.ok(verified.every(options => options.origin === approved.expectedOrigin
    && options.frontendOrigin === approved.expectedFrontendOrigin));
});

test('failed or uncertain candidate deployment never triggers another deployment', async () => {
  for (const deployment of [
    { status: 'build_failed', commit: { id: 'a'.repeat(40) } },
    { status: 'update_in_progress', commit: { id: 'a'.repeat(40) } }
  ]) {
    let posts = 0;
    await assert.rejects(triggerAndVerify({
      hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
      apiKey: 'test', sha: 'a'.repeat(40), rollbackSha: 'b'.repeat(40),
      ...approved, attempts: 1,
      fetchImpl: async (url, request = {}) => {
        if (request.method === 'POST') {
          posts += 1;
          return Response.json({ deploy: { id: 'dep-123' } });
        }
        if (String(url).includes('/deploys/')) return Response.json({ id: 'dep-123', ...deployment });
        return preflightResponse(url);
      }
    }), /build_failed|did not become live/);
    assert.equal(posts, 1);
  }
});

test('deployment requires a different approved rollback SHA before any request', async () => {
  let requests = 0;
  const sha = 'a'.repeat(40);
  await assert.rejects(triggerAndVerify({
    hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
    apiKey: 'test', sha, rollbackSha: sha, ...approved,
    fetchImpl: async () => { requests += 1; throw new Error('unexpected'); }
  }), /different approved rollback SHA/);
  assert.equal(requests, 0);
});

test('staging origin parser requires an exact HTTPS origin', () => {
  assert.equal(parseOrigin('https://staging.example.test'), 'https://staging.example.test');
  for (const origin of [
    'http://staging.example.test',
    'https://user@example.test',
    'https://example.test/api',
    'https://example.test?token=value'
  ]) {
    assert.throws(() => parseOrigin(origin), /exact HTTPS origin/);
  }
});

test('staging verifier retries readiness and enforces disabled launch features', async () => {
  const calls = [];
  let readyChecks = 0;
  const fetchImpl = async (url, options = {}) => {
    calls.push(url);
    if (options.method === 'OPTIONS') {
      assert.equal(options.headers.origin, 'https://frontend.example.test');
      assert.equal(options.headers['access-control-request-method'], 'POST');
      assert.equal(options.headers['access-control-request-headers'], 'authorization,content-type');
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': 'https://frontend.example.test',
          'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE',
          'access-control-allow-headers': 'Authorization,Content-Type'
        }
      });
    }
    if (url.endsWith('/api-config.js')) {
      return new Response(
        'window.PROPINET_API_BASE_URL = "https://staging.example.test";\n',
        { status: 200 }
      );
    }
    if (url.endsWith('/api/ready') && readyChecks++ === 0) {
      return new Response(JSON.stringify({ ok: false, status: 'not_ready' }), { status: 503 });
    }
    if (url.endsWith('/api/launch-config')) {
      return new Response(JSON.stringify({
        features: { authentication: false, marketplace: false, enquiries: false },
        investorGroups: { nonBinding: true }
      }), { status: 200 });
    }
    if (url.endsWith('/api/investment-opportunities') || url.endsWith('/api/monetization/advertisements')) {
      return Response.json({ feature: 'marketplace' }, { status: 503 });
    }
    if (url.endsWith('/api/monetization/catalog')) {
      return new Response(JSON.stringify({
        payments: {
          enabled: false,
          complianceApproved: false,
          verificationTested: false,
          investmentFeesCompliant: false
        }
      }), { status: 200 });
    }
    if (url.endsWith('/api/monetization/webhooks/paystack')) {
      assert.equal(options.method, 'POST');
      assert.equal(options.body, '{}');
      return new Response(JSON.stringify({ message: 'Payments are disabled for this environment.' }), {
        status: 503
      });
    }
    return new Response(JSON.stringify(
      url.endsWith('/api/ready')
        ? { ok: true, status: 'ready', service: 'propinet-global-api' }
        : { ok: true, service: 'propinet-global-api' }
    ), {
      status: 200,
      headers: url.endsWith('/api/health')
        ? { 'access-control-allow-origin': 'https://frontend.example.test' }
        : {}
    });
  };
  const sleeps = [];
  const result = await verifyReadyDeployment({
    origin: 'https://staging.example.test',
    frontendOrigin: 'https://frontend.example.test',
    fetchImpl,
    attempts: 2,
    delayMs: 1,
    sleep: async milliseconds => { sleeps.push(milliseconds); }
  });
  assert.deepEqual(result.restrictions, {
    features: {
      authentication: false,
      marketplace: false,
      enquiries: false
    },
    payments: false,
    investmentFees: false
  });
  assert.deepEqual(sleeps, [1]);
  assert.equal(calls.filter(url => url.endsWith('/api/health')).length, 3);
  assert.ok(calls.includes('https://frontend.example.test/api-config.js'));
  for (const headers of [
    { 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE', 'access-control-allow-headers': 'Authorization,Content-Type' },
    { 'access-control-allow-origin': 'https://frontend.example.test', 'access-control-allow-methods': 'GET,POST', 'access-control-allow-headers': 'Authorization,Content-Type' },
    { 'access-control-allow-origin': 'https://frontend.example.test', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE', 'access-control-allow-headers': 'Content-Type' }
  ]) {
    await assert.rejects(
      verifyReadyDeployment({
        origin: 'https://staging.example.test',
        frontendOrigin: 'https://frontend.example.test',
        fetchImpl: (url, options) => options?.method === 'OPTIONS'
          ? Promise.resolve(new Response(null, { status: 204, headers }))
          : fetchImpl(url, options),
        attempts: 1
      }),
      /CORS preflight/
    );
  }
});

test('staging verifier rejects an enabled customer-facing feature', async () => {
  const fetchImpl = async url => {
    if (url.endsWith('/api-config.js')) {
      return new Response('window.PROPINET_API_BASE_URL = "https://staging.example.test";\n');
    }
    if (url.endsWith('/api/launch-config')) {
      return new Response(JSON.stringify({
        features: { authentication: true, marketplace: false, enquiries: false },
        investorGroups: { nonBinding: true }
      }), { status: 200 });
    }
    if (url.endsWith('/api/ready')) {
      return new Response(JSON.stringify({ ok: true, status: 'ready' }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, service: 'propinet-global-api' }), {
      status: 200,
      headers: { 'access-control-allow-origin': 'https://frontend.example.test' }
    });
  };
  await assert.rejects(
    verifyReadyDeployment({
      origin: 'https://staging.example.test',
      frontendOrigin: 'https://frontend.example.test',
      fetchImpl,
      attempts: 1
    }),
    /authentication disabled/
  );
});

test('staging verifier rejects enabled payment processing', async () => {
  const fetchImpl = async url => {
    if (url.endsWith('/api-config.js')) {
      return new Response('window.PROPINET_API_BASE_URL = "https://staging.example.test";\n');
    }
    if (url.endsWith('/api/launch-config')) {
      return new Response(JSON.stringify({
        features: { authentication: false, marketplace: false, enquiries: false },
        investorGroups: { nonBinding: true }
      }), { status: 200 });
    }
    if (url.endsWith('/api/investment-opportunities') || url.endsWith('/api/monetization/advertisements')) {
      return Response.json({ feature: 'marketplace' }, { status: 503 });
    }
    if (url.endsWith('/api/monetization/catalog')) {
      return new Response(JSON.stringify({
        payments: {
          enabled: true,
          complianceApproved: true,
          verificationTested: true,
          investmentFeesCompliant: false
        }
      }), { status: 200 });
    }
    if (url.endsWith('/api/ready')) {
      return new Response(JSON.stringify({ ok: true, status: 'ready' }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, service: 'propinet-global-api' }), {
      status: 200,
      headers: { 'access-control-allow-origin': 'https://frontend.example.test' }
    });
  };
  await assert.rejects(
    verifyReadyDeployment({
      origin: 'https://staging.example.test',
      frontendOrigin: 'https://frontend.example.test',
      fetchImpl,
      attempts: 1
    }),
    /payments and investment fees disabled/
  );
});

test('staging verifier rejects marketplace routes that remain accessible despite disabled configuration', async () => {
  for (const exposed of ['/api/investment-opportunities', '/api/monetization/advertisements']) {
    const fetchImpl = async url => {
      const pathname = new URL(url).pathname;
      if (pathname === '/api-config.js') {
        return new Response('window.PROPINET_API_BASE_URL = "https://staging.example.test";\n');
      }
      if (pathname === '/api/launch-config') {
        return Response.json({ features: { authentication: false, marketplace: false, enquiries: false },
          investorGroups: { nonBinding: true } });
      }
      if (pathname === '/api/monetization/catalog') {
        return Response.json({ payments: { enabled: false, complianceApproved: false,
          verificationTested: false, investmentFeesCompliant: false } });
      }
      if (pathname === '/api/monetization/webhooks/paystack') return Response.json({}, { status: 503 });
      if (pathname === exposed) return Response.json([]);
      if (['/api/investment-opportunities', '/api/monetization/advertisements'].includes(pathname)) {
        return Response.json({ feature: 'marketplace' }, { status: 503 });
      }
      return Response.json(
        { ok: true, status: 'ready', service: 'propinet-global-api' },
        { headers: { 'access-control-allow-origin': 'https://frontend.example.test' } }
      );
    };
    await assert.rejects(
      verifyReadyDeployment({
        origin: 'https://staging.example.test',
        frontendOrigin: 'https://frontend.example.test',
        fetchImpl,
        attempts: 1
      }),
      /marketplace.*disabled/
    );
  }
});

test('staging verifier rejects wrong frontend API configuration and CORS', async () => {
  const apiOrigin = 'https://staging.example.test';
  const frontendOrigin = 'https://frontend.example.test';
  for (const [configuredApi, corsOrigin, expected] of [
    ['https://api.production.example.test', frontendOrigin, /api-config\.js.*approved staging API/],
    [apiOrigin, 'https://other.example.test', /allow the approved staging frontend/]
  ]) {
    const fetchImpl = async url => {
      if (url.endsWith('/api-config.js')) {
        return new Response(`window.PROPINET_API_BASE_URL = ${JSON.stringify(configuredApi)};\n`);
      }
      return Response.json(
        { ok: true, status: 'ready', service: 'propinet-global-api' },
        { headers: { 'access-control-allow-origin': corsOrigin } }
      );
    };
    await assert.rejects(
      verifyReadyDeployment({
        origin: apiOrigin,
        frontendOrigin,
        fetchImpl,
        attempts: 1
      }),
      expected
    );
  }
});
