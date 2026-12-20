const net = require('node:net');

const approvedStagingOrigin = 'https://propinet-global-staging-1208.onrender.com';

const assertApprovedStagingOrigin = origin => {
  if (origin !== approvedStagingOrigin) {
    throw new Error('Staging requires the approved Render service origin.');
  }
};

const assertNotProductionStagingOrigin = origin => {
  const hostname = new URL(origin).hostname.replace(/\.$/, '');
  if ([
    'propinetglobal.com',
    'www.propinetglobal.com',
    'api.propinetglobal.com',
    'propinetglobalcom.netlify.app'
  ].includes(hostname)) {
    throw new Error('Staging origins must not use a production API hostname or frontend hostname.');
  }
};

const isLoopbackOriginHost = (hostname) => {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const version = net.isIP(host);
  if (version === 4) return host.startsWith('127.');
  if (version !== 6) return false;
  if (host === '::1') return true;
  const mapped = host.match(/^::ffff:([0-9a-f]{1,4}):[0-9a-f]{1,4}$/);
  return Boolean(mapped && (Number.parseInt(mapped[1], 16) >> 8) === 127);
};

const parseAllowedOrigins = (value, { port = 3000, production = false } = {}) => {
  const configuredOrigins = String(value || '').split(',').map(origin => origin.trim()).filter(Boolean);
  if (production && configuredOrigins.length === 0) {
    throw new Error('Production requires CORS_ORIGIN to list the exact public frontend origin(s).');
  }

  const origins = production ? [] : [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
  for (const configuredOrigin of configuredOrigins) {
    let url;
    try {
      url = new URL(configuredOrigin);
    } catch {
      throw new Error('CORS_ORIGIN entries must be valid HTTP or HTTPS origins.');
    }

    const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if (
      (url.protocol !== 'https:' && !(localHttp && !production))
      || (production && isLoopbackOriginHost(url.hostname))
      || url.username
      || url.password
      || url.pathname !== '/'
      || url.search
      || url.hash
    ) {
      throw new Error('CORS_ORIGIN entries must be HTTPS origins without credentials, paths, queries, or fragments, and must not use loopback hosts in production.');
    }
    origins.push(url.origin);
  }
  return new Set(origins);
};

module.exports = { parseAllowedOrigins, assertNotProductionStagingOrigin, assertApprovedStagingOrigin };
