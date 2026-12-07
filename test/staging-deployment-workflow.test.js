const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { parseOrigin, verifyReadyDeployment } = require('../scripts/verify-staging-deployment');
const { triggerAndWait, triggerVerifyAndRollback } = require('../scripts/trigger-staging-deployment');

const workflowPath = path.resolve(__dirname, '../.github/workflows/staging-deploy.yml');
const workflow = fs.readFileSync(workflowPath, 'utf8');
const approved = { expectedServiceId: 'srv-123', expectedOwnerId: 'tea-123', expectedOrigin: 'https://staging.example.test' };
const stagingService = { id: 'srv-123', ownerId: 'tea-123', name: 'propinet-global-api-staging',
  type: 'web_service', serviceDetails: { url: approved.expectedOrigin } };
const stagingVariables = Object.entries({
  NODE_ENV: 'production', DATABASE_BACKEND: 'sqlite', DATABASE_PATH: '/app/data/propinet.db',
  REQUIRED_SQLITE_MOUNT_PATH: '/app/data', STAGING_BACKUP_ENABLED: 'true',
  AUTHENTICATION_ENABLED: 'false', MARKETPLACE_ENABLED: 'false', ENQUIRIES_ENABLED: 'false',
  PAYMENTS_ENABLED: 'false', PAYMENTS_COMPLIANCE_APPROVED: 'false',
  PAYMENTS_VERIFICATION_TESTED: 'false', INVESTMENT_FEES_COMPLIANCE_APPROVED: 'false'
}).map(([key, value]) => ({ envVar: { key, value } }));
const preflightResponse = url => String(url).includes('/env-vars?')
  ? Response.json(stagingVariables) : Response.json(stagingService);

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

test('staging deployment workflow gates on exact-release CI and keeps Render auto deploy off', () => {
  assert.match(workflow, /head_sha=\$\{EXPECTED_SHA\}/);
  assert.match(workflow, /\.github\/workflows\/ci\.yml/);
  assert.match(workflow, /conclusion == \\"success\\"/);
  assert.match(workflow, /PAYMENTS_ENABLED/);
  assert.match(workflow, /numInstances/);
  assert.match(workflow, /git ls-remote origin refs\/heads\/release\/staging-2026-12-01/);
  assert.match(workflow, /rollback_sha:/);
  assert.match(workflow, /ROLLBACK_SHA/);
  assert.match(workflow, /trigger-staging-deployment\.js/);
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

test('deployment trigger pins the approved commit and waits for that deploy to become live', async () => {
  const sha = 'a'.repeat(40);
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    if (requests.length <= 2) return preflightResponse(url);
    if (requests.length === 3) return Response.json({ deploy: { id: 'dep-123' } });
    return Response.json({
      id: 'dep-123', commit: { id: sha }, status: requests.length === 4 ? 'build_in_progress' : 'live'
    });
  };
  const result = await triggerAndWait({
    hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
    apiKey: 'synthetic-api-key', sha, ...approved, fetchImpl, sleep: async () => {}
  });
  assert.equal(new URL(requests[2].url).searchParams.get('ref'), sha);
  assert.equal(requests[2].options.method, 'POST');
  assert.equal(requests[3].url, 'https://api.render.com/v1/services/srv-123/deploys/dep-123');
  assert.deepEqual(result, { deployId: 'dep-123', sha });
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
    { service: { ...stagingService, ownerId: 'tea-other' } },
    { service: { ...stagingService, serviceDetails: { url: 'https://other.example.test' } } },
    { variables: stagingVariables.map(item => item.envVar.key === 'PAYMENTS_ENABLED'
      ? { envVar: { key: 'PAYMENTS_ENABLED', value: 'true' } } : item) },
    { variables: [...stagingVariables, { envVar: { key: 'DATABASE_URL', value: 'synthetic' } }] }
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

test('candidate verification failure redeploys and verifies the approved rollback SHA', async () => {
  const sha = 'a'.repeat(40);
  const rollbackSha = 'b'.repeat(40);
  const deployed = [];
  const verified = [];
  const fetchImpl = async (url, request = {}) => {
    const value = String(url);
    if (value.includes('/env-vars?')) return Response.json(stagingVariables);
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
    if (deployed.at(-1) === sha) throw new Error('candidate controls failed');
    return { restrictions: { features: { authentication: false, marketplace: false, enquiries: false } } };
  };
  await assert.rejects(triggerVerifyAndRollback({
    hook: 'https://api.render.com/deploy/srv-123?key=synthetic',
    apiKey: 'test', sha, rollbackSha, ...approved, fetchImpl,
    verify, verificationAttempts: 1, verificationDelayMs: 0, sleep: async () => {}
  }), /rolled back.*verified/i);
  assert.deepEqual(deployed, [sha, rollbackSha]);
  assert.equal(verified.length, 2);
  assert.ok(verified.every(options => options.origin === approved.expectedOrigin));
});

test('deployment requires a different approved rollback SHA before any request', async () => {
  let requests = 0;
  const sha = 'a'.repeat(40);
  await assert.rejects(triggerVerifyAndRollback({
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
    ), { status: 200 });
  };
  const sleeps = [];
  const result = await verifyReadyDeployment({
    origin: 'https://staging.example.test',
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
  assert.equal(calls.filter(url => url.endsWith('/api/health')).length, 2);
});

test('staging verifier rejects an enabled customer-facing feature', async () => {
  const fetchImpl = async url => {
    if (url.endsWith('/api/launch-config')) {
      return new Response(JSON.stringify({
        features: { authentication: true, marketplace: false, enquiries: false },
        investorGroups: { nonBinding: true }
      }), { status: 200 });
    }
    if (url.endsWith('/api/ready')) {
      return new Response(JSON.stringify({ ok: true, status: 'ready' }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, service: 'propinet-global-api' }), { status: 200 });
  };
  await assert.rejects(
    verifyReadyDeployment({ origin: 'https://staging.example.test', fetchImpl, attempts: 1 }),
    /authentication disabled/
  );
});

test('staging verifier rejects enabled payment processing', async () => {
  const fetchImpl = async url => {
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
    return new Response(JSON.stringify({ ok: true, service: 'propinet-global-api' }), { status: 200 });
  };
  await assert.rejects(
    verifyReadyDeployment({ origin: 'https://staging.example.test', fetchImpl, attempts: 1 }),
    /payments and investment fees disabled/
  );
});

test('staging verifier rejects marketplace routes that remain accessible despite disabled configuration', async () => {
  for (const exposed of ['/api/investment-opportunities', '/api/monetization/advertisements']) {
    const fetchImpl = async url => {
      const pathname = new URL(url).pathname;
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
      return Response.json({ ok: true, status: 'ready', service: 'propinet-global-api' });
    };
    await assert.rejects(
      verifyReadyDeployment({ origin: 'https://staging.example.test', fetchImpl, attempts: 1 }),
      /marketplace.*disabled/
    );
  }
});
