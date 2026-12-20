#!/usr/bin/env node

const { assertNotProductionStagingOrigin } = require('../src/origins');

const parseOrigin = value => {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Staging API origin must be a valid absolute URL.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || url.pathname !== '/' || !url.hostname) {
    throw new Error('Staging API origin must be an exact HTTPS origin without credentials, path, query or fragment.');
  }
  return url.origin;
};

const parseStagingOrigin = value => {
  const origin = parseOrigin(value);
  assertNotProductionStagingOrigin(origin);
  return origin;
};

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

const requestJson = async (fetchImpl, origin, pathname, options = {}) => {
  const response = await fetchImpl(`${origin}${pathname}`, {
    ...options,
    headers: { accept: 'application/json', ...options.headers },
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error(`${pathname} did not return JSON.`);
  }
  return { response, body };
};

const requestText = async (fetchImpl, origin, pathname) => {
  const response = await fetchImpl(`${origin}${pathname}`, {
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`${pathname} did not return a successful response.`);
  return { response, body: await response.text() };
};

const verifyBrowserPreflight = async (fetchImpl, origin, frontendOrigin) => {
  const response = await fetchImpl(`${origin}/api/health`, {
    method: 'OPTIONS',
    headers: {
      origin: frontendOrigin,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization,content-type'
    },
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  const values = name => new Set(
    (response.headers.get(name) || '').split(',').map(value => value.trim().toLowerCase())
  );
  const methods = values('access-control-allow-methods');
  const headers = values('access-control-allow-headers');
  if (!response.ok
    || response.headers.get('access-control-allow-origin') !== frontendOrigin
    || !['get', 'post', 'put', 'patch', 'delete'].every(method => methods.has(method))
    || !['authorization', 'content-type'].every(header => headers.has(header))) {
    throw new Error('API CORS preflight does not allow the staging frontend browser requests.');
  }
};

const verifyReadyDeployment = async ({
  origin,
  frontendOrigin,
  fetchImpl = fetch,
  attempts = 30,
  delayMs = 10000,
  sleep = delay
}) => {
  const checkedOrigin = parseStagingOrigin(origin);
  const checkedFrontendOrigin = parseStagingOrigin(frontendOrigin);
  if (!Number.isSafeInteger(attempts) || attempts < 1 || !Number.isSafeInteger(delayMs) || delayMs < 0) {
    throw new Error('Positive attempts and a nonnegative delay are required.');
  }
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const frontendConfig = await requestText(fetchImpl, checkedFrontendOrigin, '/api-config.js');
      const expectedApiBaseUrl = checkedFrontendOrigin === checkedOrigin ? '' : checkedOrigin;
      const expectedConfig = `window.PROPINET_API_BASE_URL = ${JSON.stringify(expectedApiBaseUrl)};`;
      if (frontendConfig.body !== expectedConfig && frontendConfig.body !== `${expectedConfig}\n`) {
        throw new Error('/api-config.js does not target the approved staging API origin.');
      }
      const health = await requestJson(fetchImpl, checkedOrigin, '/api/health', {
        headers: { origin: checkedFrontendOrigin }
      });
      if (health.response.status !== 200 || health.body.ok !== true
        || health.body.service !== 'propinet-global-api') {
        throw new Error('/api/health did not report the expected service.');
      }
      if (health.response.headers.get('access-control-allow-origin') !== checkedFrontendOrigin) {
        throw new Error('/api/health did not allow the approved staging frontend origin.');
      }
      const ready = await requestJson(fetchImpl, checkedOrigin, '/api/ready');
      if (ready.response.status !== 200 || ready.body.ok !== true || ready.body.status !== 'ready') {
        throw new Error('/api/ready is not ready.');
      }
      const restrictions = await verifyRestrictions(fetchImpl, checkedOrigin);
      await verifyBrowserPreflight(fetchImpl, checkedOrigin, checkedFrontendOrigin);
      return {
        origin: checkedOrigin,
        frontendOrigin: checkedFrontendOrigin,
        health: health.body,
        ready: ready.body,
        restrictions
      };
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(delayMs);
    }
  }
  throw new Error(`Staging verification failed after ${attempts} attempts: ${lastError.message}`);
};

const verifyRestrictions = async (fetchImpl, origin) => {
  const launch = await requestJson(fetchImpl, origin, '/api/launch-config');
  if (launch.response.status !== 200) throw new Error('/api/launch-config did not return 200.');
  const expected = { authentication: false, marketplace: false, enquiries: false };
  for (const [feature, enabled] of Object.entries(expected)) {
    if (launch.body?.features?.[feature] !== enabled) {
      throw new Error(`/api/launch-config must keep ${feature} disabled.`);
    }
  }
  if (launch.body?.investorGroups?.nonBinding !== true) {
    throw new Error('/api/launch-config must retain the non-binding investor-group restriction.');
  }
  for (const pathname of ['/api/investment-opportunities', '/api/monetization/advertisements']) {
    const marketplace = await requestJson(fetchImpl, origin, pathname);
    if (marketplace.response.status !== 503 || marketplace.body?.feature !== 'marketplace') {
      throw new Error(`${pathname} must keep marketplace disabled.`);
    }
  }
  const catalog = await requestJson(fetchImpl, origin, '/api/monetization/catalog');
  if (catalog.response.status !== 200) throw new Error('/api/monetization/catalog did not return 200.');
  if (catalog.body?.payments?.enabled !== false
    || catalog.body?.payments?.complianceApproved !== false
    || catalog.body?.payments?.verificationTested !== false
    || catalog.body?.payments?.investmentFeesCompliant !== false) {
    throw new Error('/api/monetization/catalog must report payments and investment fees disabled.');
  }
  const webhook = await requestJson(
    fetchImpl,
    origin,
    '/api/monetization/webhooks/paystack',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    }
  );
  if (webhook.response.status !== 503) {
    throw new Error('The staging payment webhook must return 503 while payments are disabled.');
  }
  return {
    features: launch.body.features,
    payments: false,
    investmentFees: false
  };
};

const parseArguments = args => {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index];
    if (!['--origin', '--frontend-origin'].includes(name) || options[name] || !args[index + 1] || args[index + 1].startsWith('--')) {
      throw new Error(`Invalid option: ${name}`);
    }
    options[name] = args[++index];
  }
  if (!options['--origin'] || !options['--frontend-origin']) {
    throw new Error(
      'Usage: verify-staging-deployment.js --origin <https-origin> --frontend-origin <https-origin>'
    );
  }
  return { origin: options['--origin'], frontendOrigin: options['--frontend-origin'] };
};

const main = async () => {
  const result = await verifyReadyDeployment(parseArguments(process.argv.slice(2)));
  console.log(JSON.stringify({
    event: 'staging_deployment_verified',
    origin: result.origin,
    frontendOrigin: result.frontendOrigin,
    ready: true,
    restrictions: result.restrictions
  }));
};

if (require.main === module) {
  main().catch(error => {
    console.error(JSON.stringify({ event: 'staging_deployment_verification_failed', detail: error.message }));
    process.exitCode = 1;
  });
}

module.exports = { parseOrigin, parseStagingOrigin, verifyReadyDeployment };
