const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const root = fs.realpathSync(path.resolve(__dirname, '..'));
const defaultOutput = path.join(root, 'dist');
const configuredOutput = process.env.PROPINET_BUILD_OUTPUT;
const output = path.resolve(configuredOutput || defaultOutput);
const frontendFiles = ['index.html', 'app.js', 'styles.css', 'currency-data.js', 'phone-data.js'];

function isNetlifyBuild() {
  return String(process.env.NETLIFY || '').trim().toLowerCase() === 'true';
}

function isLoopbackHostname(hostname) {
  const normalized = hostname.toLowerCase().replace(/\.$/, '');
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) return true;

  const address = normalized.startsWith('[') && normalized.endsWith(']')
    ? normalized.slice(1, -1)
    : normalized;
  const addressType = net.isIP(address);
  if (addressType === 4) return Number(address.split('.')[0]) === 127;
  if (addressType !== 6) return false;
  if (address === '::1') return true;
  if (address.startsWith('::ffff:')) {
    const mappedIpv4 = address.slice('::ffff:'.length).split(':');
    return mappedIpv4.length === 2
      && (Number.parseInt(mappedIpv4[0], 16) >> 8) === 127;
  }
  return false;
}

function validateOutputDirectory() {
  if (
    configuredOutput
    && (configuredOutput.includes('\0') || configuredOutput.split(/[\\/]+/).includes('..'))
  ) {
    throw new Error('PROPINET_BUILD_OUTPUT must not contain directory traversal.');
  }
  if (output !== defaultOutput) {
    throw new Error('PROPINET_BUILD_OUTPUT may only target the project dist directory.');
  }

  let outputStat;
  try {
    outputStat = fs.lstatSync(output);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (outputStat.isSymbolicLink()) {
    throw new Error('The project dist directory must not be a symbolic link.');
  }
  if (!outputStat.isDirectory()) {
    throw new Error('The project dist path must be a directory.');
  }
  if (outputStat.dev !== fs.statSync(root).dev) {
    throw new Error('The project dist directory must be on the project filesystem.');
  }
}

function getApiBaseUrl() {
  const value = (process.env.PUBLIC_API_BASE_URL || '').trim();
  if (!value) {
    if (isNetlifyBuild()) {
      throw new Error('PUBLIC_API_BASE_URL must be set to the public Express API origin for Netlify deployments.');
    }
    return '';
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('PUBLIC_API_BASE_URL must be an absolute public API origin.');
  }

  const netlifyBuild = isNetlifyBuild();
  const loopback = isLoopbackHostname(url.hostname);
  if (netlifyBuild && loopback) {
    throw new Error('PUBLIC_API_BASE_URL must not use a loopback host for Netlify deployments.');
  }

  const localHttp = url.protocol === 'http:' && loopback && !netlifyBuild;
  if (
    (url.protocol !== 'https:' && !localHttp) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('PUBLIC_API_BASE_URL must be an HTTPS origin without credentials, path, query, or fragment.');
  }

  return url.origin;
}

for (const file of frontendFiles) {
  if (!fs.existsSync(path.join(root, file))) {
    throw new Error(`Required frontend file is missing: ${file}`);
  }
}

const apiBaseUrl = getApiBaseUrl();
validateOutputDirectory();

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

for (const file of frontendFiles) {
  fs.copyFileSync(path.join(root, file), path.join(output, file));
}

fs.writeFileSync(
  path.join(output, 'api-config.js'),
  `window.PROPINET_API_BASE_URL = ${JSON.stringify(apiBaseUrl)};\n`
);

if (!apiBaseUrl) {
  console.warn('PUBLIC_API_BASE_URL is not set; the frontend will use same-origin /api.');
}

console.log(`Built Netlify frontend in ${path.relative(root, output)}.`);
