const net = require('node:net');
const { spawnSync } = require('node:child_process');

const deploymentMarkers = [
  ['NETLIFY', ['true']],
  ['VERCEL', ['1', 'true']],
  ['AWS_LAMBDA_FUNCTION_NAME'],
  ['AWS_EXECUTION_ENV'],
  ['ECS_CONTAINER_METADATA_URI'],
  ['ECS_CONTAINER_METADATA_URI_V4'],
  ['K_SERVICE'],
  ['DYNO'],
  ['RENDER'],
  ['FLY_APP_NAME'],
  ['RAILWAY_ENVIRONMENT'],
  ['WEBSITE_INSTANCE_ID'],
  ['DIGITALOCEAN_APP_PLATFORM'],
  ['KUBERNETES_SERVICE_HOST'],
  ['CONTAINER_APP_NAME']
];

const isLoopbackHost = (value) => {
  const host = String(value || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost') return true;
  const addressType = net.isIP(host);
  if (addressType === 4) return Number(host.split('.')[0]) === 127;
  return addressType === 6 && host === '::1';
};

const isDevelopmentEnvironment = (environment = process.env) => {
  if (String(environment.NODE_ENV || '').trim().toLowerCase() !== 'development') return false;
  const isDeployed = deploymentMarkers.some(([name, acceptedValues]) => {
    const value = String(environment[name] || '').trim().toLowerCase();
    return value && (!acceptedValues || acceptedValues.includes(value));
  });
  return !isDeployed
    && String(environment.PROPINET_LOCAL_DEVELOPMENT || '').trim().toLowerCase() === 'true'
    && isLoopbackHost(environment.HOST);
};

const isProductionEnvironment = (environment = process.env) => (
  !isDevelopmentEnvironment(environment)
);

const parseTrustProxySetting = (value) => {
  if (value === undefined || value === '') return false;
  if (typeof value !== 'string') {
    throw new Error('TRUST_PROXY must be a decimal hop count or a comma-separated list of trusted IP addresses or CIDR ranges.');
  }

  const setting = value.trim();
  if (!setting) {
    throw new Error('TRUST_PROXY must not contain only whitespace.');
  }

  if (/^\d+$/.test(setting)) {
    const hops = Number(setting);
    if (!Number.isSafeInteger(hops) || hops > 10) {
      throw new Error('TRUST_PROXY hop count must be between 0 and 10.');
    }
    return hops;
  }

  const entries = setting.split(',').map(entry => entry.trim());
  if (entries.some(entry => !entry) || new Set(entries).size !== entries.length) {
    throw new Error('TRUST_PROXY must contain non-empty, unique proxy addresses or CIDR ranges.');
  }

  for (const entry of entries) {
    const parts = entry.split('/');
    if (parts.length > 2) {
      throw new Error('TRUST_PROXY entries must be IP addresses or IP CIDR ranges.');
    }

    const address = parts[0];
    const version = net.isIP(address);
    if (!version || address === '0.0.0.0' || address === '::') {
      throw new Error('TRUST_PROXY entries must be valid, non-unspecified IP addresses or CIDR ranges.');
    }
    if (parts.length === 1) continue;

    const prefix = parts[1];
    const maxPrefix = version === 4 ? 32 : 128;
    if (!/^\d+$/.test(prefix)) {
      throw new Error('TRUST_PROXY CIDR prefixes must be decimal integers.');
    }

    const prefixLength = Number(prefix);
    const minPrefix = version === 4 ? 16 : 48;
    if (!Number.isSafeInteger(prefixLength) || prefixLength < minPrefix || prefixLength > maxPrefix) {
      throw new Error(`TRUST_PROXY IPv${version} CIDR prefixes must be between ${minPrefix} and ${maxPrefix}.`);
    }
  }

  return entries;
};

const isRepeatedSecret = (value) => {
  const prefixLengths = new Uint32Array(value.length);
  for (let index = 1; index < value.length; index += 1) {
    let length = prefixLengths[index - 1];
    while (length > 0 && value[index] !== value[length]) length = prefixLengths[length - 1];
    if (value[index] === value[length]) length += 1;
    prefixLengths[index] = length;
  }
  const period = value.length - prefixLengths[value.length - 1];
  return value.length > 0 && period <= value.length / 2;
};

const validateJwtSecretEnvironment = (environment = process.env) => {
  const secret = String(environment.JWT_SECRET || '');
  if (!isProductionEnvironment(environment)) return secret || 'dev-secret-change-me';

  if (
    secret.length < 32
    || secret === 'dev-secret-change-me'
    || /^replace-with-/i.test(secret)
    || /^\s+$/.test(secret)
    || isRepeatedSecret(secret)
  ) {
    throw new Error('Production requires an explicit JWT_SECRET of at least 32 characters that is not a development default, placeholder, or repeated value.');
  }
  return secret;
};

const validateAdminBootstrapEnvironment = (environment = process.env) => {
  const production = isProductionEnvironment(environment);
  if (production) {
    const adminEmail = String(environment.ADMIN_EMAIL || '').trim().toLowerCase();
    const adminPassword = String(environment.ADMIN_PASSWORD || '');
    if (
      !adminEmail
      || adminEmail === 'admin@your-domain.com'
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)
      || !adminPassword
      || adminPassword === 'Admin@1234'
      || /^replace-with-/i.test(adminPassword)
      || adminPassword.trim().length < 12
      || Buffer.byteLength(adminPassword, 'utf8') > 1024
      || isRepeatedSecret(adminPassword)
    ) {
      throw new Error('Non-development environments require ADMIN_EMAIL to be valid and an ADMIN_PASSWORD of at least 12 characters and at most 1024 UTF-8 bytes that is not the development default, a placeholder, or a repeated value.');
    }
  }
  return production;
};

const validateAgeRecipient = recipient => {
  if (typeof recipient !== 'string' || !/^age1\S+$/.test(recipient)) {
    throw new Error('Staging backup requires a working age executable and valid public recipient.');
  }
  const result = spawnSync('age', ['-r', recipient], {
    input: Buffer.alloc(0),
    timeout: 10000,
    maxBuffer: 4096
  });
  if (result.error || result.status !== 0) {
    throw new Error('Staging backup requires a working age executable and valid public recipient.');
  }
};

module.exports = {
  isDevelopmentEnvironment,
  isProductionEnvironment,
  parseTrustProxySetting,
  validateJwtSecretEnvironment,
  validateAdminBootstrapEnvironment,
  validateAgeRecipient
};
