#!/usr/bin/env node
const { parseOrigin, parseStagingOrigin, verifyReadyDeployment } = require('./verify-staging-deployment');
const {
  parseTrustProxySetting,
  validateAdminBootstrapEnvironment,
  validateJwtSecretEnvironment,
  validateAgeRecipient
} = require('../src/runtime-environment');
const { parseAllowedOrigins, assertApprovedStagingOrigin } = require('../src/origins');
const { normalizeEmail, parseStagingEmailAllowlist, stagingEmailProviderErrors } = require('../src/staging-email-isolation');
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

const expectedServiceName = 'propinet-global-staging-1208';
const expectedServiceBranch = 'release/staging-2026-12-01';
const notificationPlaceholderPattern = /^(?:replace-with|your[-_])|your[-_](?:domain|verified)|example\.com/i;
const r2PlaceholderPattern = /^(?:placeholder|replace|change|your|example|dummy|sample|todo|test(?:[-_]|$)|xxx|<|\$\{)/i;

const configuredValue = value => (
  typeof value === 'string'
  && Boolean(value.trim())
  && !notificationPlaceholderPattern.test(value.trim())
);

const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());

const validR2Endpoint = value => (
  /^https:\/\/[a-f0-9]{32}\.(?:eu\.)?r2\.cloudflarestorage\.com$/i.test(String(value || ''))
);

const validR2Bucket = value => (
  /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(String(value || ''))
);

const validR2Prefix = value => (
  /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(String(value || ''))
  && String(value).split('/')[0] === 'staging'
  && Buffer.byteLength(String(value), 'utf8') <= 900
);

const validR2Credential = value => (
  typeof value === 'string'
  && Boolean(value)
  && value === value.trim()
  && !r2PlaceholderPattern.test(value)
  && !/^(.)\1+$/.test(value)
);

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const failForSettings = names => {
  throw new Error(`Staging isolation preflight found invalid or missing settings: ${names.join(', ')}.`);
};

const validateStagingEnvironment = (settings, expectedApiOrigin, expectedFrontendOrigin) => {
  const required = {
    NODE_ENV: 'production',
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: '/app/data/propinet.db',
    REQUIRED_SQLITE_MOUNT_PATH: '/app/data',
    BACKUP_DIR: '/app/data/backups',
    STAGING_BACKUP_ENABLED: 'true',
    STAGING_BACKUP_R2_WRITE_APPROVED: 'true',
    BACKUP_ALERT_COMMAND: '/app/scripts/backup-alert.js',
    BACKUP_ALERT_STATE_DIR: '/app/data/backups',
    STAGING_EMAIL_ONLY: 'true',
    STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED: 'true',
    AUTHENTICATION_ENABLED: 'false',
    MARKETPLACE_ENABLED: 'false',
    ENQUIRIES_ENABLED: 'false',
    PAYMENTS_ENABLED: 'false',
    PAYMENTS_COMPLIANCE_APPROVED: 'false',
    PAYMENTS_VERIFICATION_TESTED: 'false',
    INVESTMENT_FEES_COMPLIANCE_APPROVED: 'false'
  };
  const invalidSettings = Object.entries(required)
    .filter(([name, value]) => settings.get(name) !== value)
    .map(([name]) => name);

  const environment = Object.fromEntries(settings);
  for (const [name, value] of [['STAGING_API_ORIGIN', expectedApiOrigin], ['STAGING_FRONTEND_ORIGIN', expectedFrontendOrigin]]) {
    try {
      assertApprovedStagingOrigin(parseStagingOrigin(value));
    } catch {
      invalidSettings.push(name);
    }
  }
  try {
    validateJwtSecretEnvironment(environment);
  } catch {
    invalidSettings.push('JWT_SECRET');
  }
  try {
    validateAdminBootstrapEnvironment(environment);
  } catch {
    invalidSettings.push('ADMIN_EMAIL', 'ADMIN_PASSWORD');
  }
  try {
    parseTrustProxySetting(environment.TRUST_PROXY);
  } catch {
    invalidSettings.push('TRUST_PROXY');
  }
  try {
    const allowedOrigins = parseAllowedOrigins(environment.CORS_ORIGIN, { production: true });
    const frontendOrigin = parseStagingOrigin(expectedFrontendOrigin);
    assert(
      allowedOrigins.size === 1 && allowedOrigins.has(frontendOrigin)
        && String(environment.CORS_ORIGIN || '').split(',').length === 1,
      'CORS does not exactly match the approved staging frontend origin.'
    );
  } catch {
    invalidSettings.push('CORS_ORIGIN', 'STAGING_FRONTEND_ORIGIN');
  }
  const invalidEmail = [
    !configuredValue(environment.RESEND_API_KEY) && 'RESEND_API_KEY',
    !configuredValue(environment.EMAIL_FROM) && 'EMAIL_FROM',
    stagingEmailProviderErrors(environment).length && 'RESEND_API_KEY or EMAIL_FROM staging isolation',
    !(configuredValue(environment.ADMIN_EMAIL) && validEmail(environment.ADMIN_EMAIL)) && 'ADMIN_EMAIL',
    !validEmail(environment.BACKUP_ALERT_EMAIL) && 'BACKUP_ALERT_EMAIL'
  ].filter(Boolean);
  try {
    const allowlist = parseStagingEmailAllowlist(environment.STAGING_EMAIL_ALLOWLIST);
    if (!allowlist.has(normalizeEmail(environment.ADMIN_EMAIL))) {
      invalidEmail.push('ADMIN_EMAIL', 'STAGING_EMAIL_ALLOWLIST');
    }
    if (!allowlist.has(normalizeEmail(environment.BACKUP_ALERT_EMAIL))) {
      invalidEmail.push('BACKUP_ALERT_EMAIL', 'STAGING_EMAIL_ALLOWLIST');
    }
  } catch {
    invalidEmail.push('STAGING_EMAIL_ALLOWLIST');
  }
  invalidSettings.push(...invalidEmail);
  const invalidBackup = [
    !/^age1\S+$/.test(String(environment.BACKUP_AGE_RECIPIENT || '')) && 'BACKUP_AGE_RECIPIENT',
    !validR2Endpoint(environment.R2_ENDPOINT) && 'R2_ENDPOINT',
    !validR2Bucket(environment.R2_BUCKET_NAME) && 'R2_BUCKET_NAME',
    !validR2Prefix(environment.R2_BACKUP_PREFIX) && 'R2_BACKUP_PREFIX',
    !validR2Credential(environment.R2_ACCESS_KEY_ID) && 'R2_ACCESS_KEY_ID',
    !validR2Credential(environment.R2_SECRET_ACCESS_KEY) && 'R2_SECRET_ACCESS_KEY'
  ].filter(Boolean);
  invalidSettings.push(...invalidBackup);
  const prohibited = ['DATABASE_URL', 'LOCAL_POSTGRES_URL', 'LOCAL_POSTGRES_DATABASE',
    'LOCAL_POSTGRES_SCHEMA', 'LOCAL_POSTGRES_ENABLED', 'PAYSTACK_SECRET_KEY',
    'PAYSTACK_WEBHOOK_SECRET', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
    'COR_ORIGIN', 'CORS_ORIGINCOR_ORIGIN']
    .filter(name => settings.has(name));
  invalidSettings.push(...prohibited);
  try {
    assert(parseOrigin(environment.PUBLIC_SITE_URL) === parseOrigin(expectedFrontendOrigin));
  } catch {
    invalidSettings.push('PUBLIC_SITE_URL');
  }
  if (invalidSettings.length) failForSettings([...new Set(invalidSettings)]);
};

const triggerAndWait = async ({ hook, apiKey, sha, expectedServiceId, expectedOwnerId, expectedOrigin,
  expectedFrontendOrigin,
  checkAgeRecipient = validateAgeRecipient,
  fetchImpl = fetch, sleep = delay, attempts = 90 }) => {
  if (!/^srv-[a-zA-Z0-9]+$/.test(expectedServiceId || '')
    || !/^(?:tea|usr)-[a-zA-Z0-9]+$/.test(expectedOwnerId || '')
    || !expectedOrigin || !expectedFrontendOrigin) {
    throw new Error('An approved staging service, owner, API origin and frontend origin are required.');
  }
  const origin = parseStagingOrigin(expectedOrigin);
  const frontendOrigin = parseStagingOrigin(expectedFrontendOrigin);
  assertApprovedStagingOrigin(origin);
  assertApprovedStagingOrigin(frontendOrigin);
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
  const readService = async (endpoint, resource) => {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        headers: { authorization: `Bearer ${apiKey}` },
        redirect: 'error', signal: AbortSignal.timeout(30000)
      });
    } catch {
      throw new Error(`Staging isolation preflight failed; Render ${resource} request failed; no deployment was triggered.`);
    }
    if (!response.ok) {
      throw new Error(`Staging isolation preflight failed; Render ${resource} returned HTTP ${response.status}; no deployment was triggered.`);
    }
    try {
      return await response.json();
    } catch {
      throw new Error(`Staging isolation preflight failed; Render ${resource} returned invalid JSON; no deployment was triggered.`);
    }
  };
  const details = await readService(serviceUrl, 'service');
  const invalidService = [
    details?.id !== expectedServiceId && 'service ID',
    details?.ownerId !== expectedOwnerId && 'owner ID',
    details?.name !== expectedServiceName && 'service name',
    details?.type !== 'web_service' && 'service type',
    !/^https:\/\/github\.com\/Edmiston68\/propinet-global(?:\.git)?\/?$/i.test(details?.repo || '') && 'repository',
    details?.rootDir !== '' && 'root directory',
    details?.serviceDetails?.runtime !== 'docker' && 'runtime',
    details?.branch !== expectedServiceBranch && 'branch',
    (details?.autoDeploy === 'yes' || details?.autoDeployTrigger !== 'off') && 'auto-deploy',
    details?.serviceDetails?.url !== origin && 'service origin',
    details?.serviceDetails?.healthCheckPath !== '/api/ready' && 'health check path',
    details?.serviceDetails?.numInstances !== 1 && 'instance count',
    (details?.serviceDetails?.autoscaling != null && details.serviceDetails.autoscaling.enabled !== false) && 'autoscaling',
    details?.serviceDetails?.disk?.mountPath !== '/app/data' && 'disk mount',
    details?.serviceDetails?.disk?.sizeGB !== 1 && 'disk size'
  ].filter(Boolean);
  if (invalidService.length) {
    throw new Error(`Staging isolation preflight failed; invalid service settings: ${invalidService.join(', ')}; no deployment was triggered.`);
  }
  const variables = await readService(`${serviceUrl}/env-vars?limit=100`, 'environment variables');
  if (!Array.isArray(variables) || variables.length >= 100) {
    throw new Error('Staging isolation preflight failed; Render environment variable list is invalid or incomplete; no deployment was triggered.');
  }
  const settings = new Map();
  for (const item of variables) {
    if (typeof item?.envVar?.key !== 'string' || settings.has(item.envVar.key)) {
      throw new Error('Staging isolation preflight failed; Render environment variable list contains an invalid or duplicate key; no deployment was triggered.');
    }
    settings.set(item.envVar.key, item.envVar.value);
  }
  validateStagingEnvironment(settings, expectedOrigin, expectedFrontendOrigin);
  const groups = await readService(
    `https://api.render.com/v1/env-groups?ownerId=${expectedOwnerId}&limit=100`,
    'environment groups'
  );
  if (!Array.isArray(groups) || groups.length >= 100 || groups.some(group =>
    group?.ownerId !== expectedOwnerId || !Array.isArray(group.serviceLinks)
    || group.serviceLinks.some(link => typeof link?.id !== 'string' || link.id === expectedServiceId))) {
    throw new Error('Staging isolation preflight failed; linked or unverifiable environment groups are not permitted.');
  }
  try {
    checkAgeRecipient(settings.get('BACKUP_AGE_RECIPIENT'));
  } catch {
    failForSettings(['BACKUP_AGE_RECIPIENT']);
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
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('Render deploy response was invalid; check the dashboard before retrying.');
  }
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
    let deploy;
    try {
      deploy = await deployResponse.json();
    } catch {
      throw new Error('Render deployment status response was invalid; check the dashboard.');
    }
    if (!deploy || typeof deploy !== 'object' || Array.isArray(deploy)) {
      throw new Error('Render deployment status response was invalid; check the dashboard.');
    }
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

const triggerAndVerify = async ({ rollbackSha, verify = verifyReadyDeployment, ...options }) => {
  if (!/^[0-9a-f]{40}$/.test(rollbackSha || '') || rollbackSha === options.sha) {
    throw new Error('A different approved rollback SHA is required before deployment.');
  }
  const candidate = await triggerAndWait(options);
  try {
    const verification = await verify({
      origin: options.expectedOrigin,
      frontendOrigin: options.expectedFrontendOrigin,
      fetchImpl: options.fetchImpl,
      attempts: options.verificationAttempts,
      delayMs: options.verificationDelayMs,
      sleep: options.sleep
    });
    return { ...candidate, verified: true, restrictions: verification.restrictions };
  } catch (candidateError) {
    throw new Error(
      'Candidate verification failed; the candidate may remain live. No automatic rollback or redeployment was attempted; stop and inspect staging.',
      { cause: candidateError }
    );
  }
};

if (require.main === module) {
  triggerAndVerify({
    hook: process.env.RENDER_STAGING_DEPLOY_HOOK_URL,
    apiKey: process.env.RENDER_STAGING_API_KEY,
    sha: process.env.EXPECTED_SHA,
    expectedServiceId: process.env.RENDER_STAGING_SERVICE_ID,
    expectedOwnerId: process.env.RENDER_STAGING_OWNER_ID,
    expectedOrigin: process.env.STAGING_API_ORIGIN,
    expectedFrontendOrigin: process.env.STAGING_FRONTEND_ORIGIN,
    rollbackSha: process.env.ROLLBACK_SHA
  }).then(result => console.log(JSON.stringify({ event: 'staging_deployment_live', ...result })))
    .catch(error => {
      console.error(`Staging deployment failed: ${error.message}`);
      if (error.cause instanceof Error) console.error(`Verification detail: ${error.cause.message}`);
      process.exitCode = 1;
    });
}

module.exports = { triggerAndWait, triggerAndVerify, validateStagingEnvironment };
