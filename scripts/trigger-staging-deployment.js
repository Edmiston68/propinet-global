#!/usr/bin/env node
const { parseOrigin, verifyReadyDeployment } = require('./verify-staging-deployment');
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

const triggerAndWait = async ({ hook, apiKey, sha, expectedServiceId, expectedOwnerId, expectedOrigin,
  fetchImpl = fetch, sleep = delay, attempts = 90 }) => {
  if (!/^srv-[a-zA-Z0-9]+$/.test(expectedServiceId || '')
    || !/^(?:tea|usr)-[a-zA-Z0-9]+$/.test(expectedOwnerId || '') || !expectedOrigin) {
    throw new Error('An approved staging service, owner and origin are required.');
  }
  const origin = parseOrigin(expectedOrigin);
  let url;
  try {
    url = new URL(hook);
  } catch {
    throw new Error('Invalid Render staging deploy hook.');
  }
  const service = /^\/deploy\/(srv-[a-zA-Z0-9]+)$/.exec(url.pathname);
  if (url.protocol !== 'https:' || url.hostname !== 'api.render.com' || url.port
    || url.username || url.password || url.hash || !service
    || [...url.searchParams.keys()].some(key => key !== 'key')
    || url.searchParams.getAll('key').length !== 1 || !url.searchParams.get('key')
    || service[1] !== expectedServiceId || !/^[0-9a-f]{40}$/.test(sha || '') || !apiKey) {
    throw new Error('Valid Render hook, API key and full release SHA are required.');
  }
  if (!Number.isSafeInteger(attempts) || attempts < 1) throw new Error('Invalid deployment polling limit.');
  const serviceUrl = `https://api.render.com/v1/services/${expectedServiceId}`;
  const readService = async endpoint => {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        headers: { authorization: `Bearer ${apiKey}` },
        redirect: 'error', signal: AbortSignal.timeout(30000)
      });
      if (!response.ok) throw new Error('Request rejected.');
      return await response.json();
    } catch {
      throw new Error('Staging isolation preflight failed; no deployment was triggered.');
    }
  };
  const details = await readService(serviceUrl);
  if (!details || details.id !== expectedServiceId || details.ownerId !== expectedOwnerId
    || details.name !== 'propinet-global-api-staging' || details.type !== 'web_service'
    || details.serviceDetails?.url !== origin) {
    throw new Error('Staging isolation preflight failed; no deployment was triggered.');
  }
  const variables = await readService(`${serviceUrl}/env-vars?limit=100`);
  if (!Array.isArray(variables) || variables.length >= 100) {
    throw new Error('Staging isolation preflight failed; no deployment was triggered.');
  }
  const settings = new Map();
  for (const item of variables) {
    if (typeof item?.envVar?.key !== 'string' || settings.has(item.envVar.key)) {
      throw new Error('Staging isolation preflight failed; no deployment was triggered.');
    }
    settings.set(item.envVar.key, item.envVar.value);
  }
  const required = {
    NODE_ENV: 'production', DATABASE_BACKEND: 'sqlite', DATABASE_PATH: '/app/data/propinet.db',
    REQUIRED_SQLITE_MOUNT_PATH: '/app/data', STAGING_BACKUP_ENABLED: 'true',
    AUTHENTICATION_ENABLED: 'false', MARKETPLACE_ENABLED: 'false', ENQUIRIES_ENABLED: 'false',
    PAYMENTS_ENABLED: 'false', PAYMENTS_COMPLIANCE_APPROVED: 'false',
    PAYMENTS_VERIFICATION_TESTED: 'false', INVESTMENT_FEES_COMPLIANCE_APPROVED: 'false'
  };
  if (Object.entries(required).some(([name, value]) => settings.get(name) !== value)
    || settings.has('DATABASE_URL')) {
    throw new Error('Staging isolation preflight failed; no deployment was triggered.');
  }
  url.searchParams.set('ref', sha);
  let response;
  try {
    response = await fetchImpl(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000) });
  } catch {
    throw new Error('Render deploy request failed or timed out; check the dashboard before retrying.');
  }
  if (response.status === 202) {
    throw new Error('Render queued a deployment without an ID; check the dashboard before retrying.');
  }
  if (response.status !== 200) throw new Error(`Render deploy request returned HTTP ${response.status}.`);
  const result = await response.json();
  const deployId = result?.deploy?.id;
  if (!/^dep-[a-zA-Z0-9]+$/.test(deployId || '')) {
    throw new Error('Render returned no valid deployment ID; check the dashboard before retrying.');
  }
  const deployUrl = `https://api.render.com/v1/services/${service[1]}/deploys/${deployId}`;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let deployResponse;
    try {
      deployResponse = await fetchImpl(deployUrl, {
        headers: { authorization: `Bearer ${apiKey}` },
        redirect: 'error',
        signal: AbortSignal.timeout(30000)
      });
    } catch {
      throw new Error('Render deployment status request failed; check the dashboard.');
    }
    if (!deployResponse.ok) throw new Error(`Render deployment status returned HTTP ${deployResponse.status}.`);
    const deploy = await deployResponse.json();
    if (deploy.id !== deployId || (deploy.commit?.id && deploy.commit.id !== sha)
      || (deploy.status === 'live' && deploy.commit?.id !== sha)) {
      throw new Error('Render deployment ID or commit does not match the approved release.');
    }
    if (deploy.status === 'live') return { deployId, sha };
    if (['build_failed', 'update_failed', 'canceled', 'pre_deploy_failed', 'deactivated'].includes(deploy.status)) {
      throw new Error(`Render deployment ended with status ${deploy.status}.`);
    }
    if (!['created', 'queued', 'build_in_progress', 'pre_deploy_in_progress', 'update_in_progress'].includes(deploy.status)) {
      throw new Error('Render returned an unknown deployment status.');
    }
    if (attempt + 1 < attempts) await sleep(10000);
  }
  throw new Error('Render deployment did not become live in time; check the dashboard.');
};

const triggerVerifyAndRollback = async ({ rollbackSha, verify = verifyReadyDeployment, ...options }) => {
  if (!/^[0-9a-f]{40}$/.test(rollbackSha || '') || rollbackSha === options.sha) {
    throw new Error('A different approved rollback SHA is required before deployment.');
  }
  let candidate;
  try {
    candidate = await triggerAndWait(options);
    const verification = await verify({
      origin: options.expectedOrigin,
      fetchImpl: options.fetchImpl,
      attempts: options.verificationAttempts,
      delayMs: options.verificationDelayMs,
      sleep: options.sleep
    });
    return { ...candidate, verified: true, restrictions: verification.restrictions };
  } catch (candidateError) {
    if (!candidate) throw candidateError;
    try {
      const rollback = await triggerAndWait({ ...options, sha: rollbackSha });
      const verification = await verify({
        origin: options.expectedOrigin,
        fetchImpl: options.fetchImpl,
        attempts: options.verificationAttempts,
        delayMs: options.verificationDelayMs,
        sleep: options.sleep
      });
      throw new AggregateError(
        [candidateError],
        `Candidate verification failed; rolled back to ${rollbackSha} and verified the restored deployment.`
      );
    } catch (rollbackError) {
      if (rollbackError instanceof AggregateError) throw rollbackError;
      throw new AggregateError(
        [candidateError, rollbackError],
        'Candidate verification failed and rollback did not complete; stop and inspect Render immediately.'
      );
    }
  }
};

if (require.main === module) {
  triggerVerifyAndRollback({
    hook: process.env.RENDER_STAGING_DEPLOY_HOOK_URL,
    apiKey: process.env.RENDER_STAGING_API_KEY,
    sha: process.env.EXPECTED_SHA,
    expectedServiceId: process.env.RENDER_STAGING_SERVICE_ID,
    expectedOwnerId: process.env.RENDER_STAGING_OWNER_ID,
    expectedOrigin: process.env.STAGING_API_ORIGIN,
    rollbackSha: process.env.ROLLBACK_SHA
  }).then(result => console.log(JSON.stringify({ event: 'staging_deployment_live', ...result })))
    .catch(error => {
      console.error(`Staging deployment failed: ${error.message}`);
      process.exitCode = 1;
    });
}

module.exports = { triggerAndWait, triggerVerifyAndRollback };
