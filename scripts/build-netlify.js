const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist');
const frontendFiles = ['index.html', 'app.js', 'styles.css'];

function getApiBaseUrl() {
  const value = (process.env.PUBLIC_API_BASE_URL || '').trim();
  if (!value) return '';

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('PUBLIC_API_BASE_URL must be an absolute public API origin.');
  }

  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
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

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

for (const file of frontendFiles) {
  fs.copyFileSync(path.join(root, file), path.join(output, file));
}

const apiBaseUrl = getApiBaseUrl();
fs.writeFileSync(
  path.join(output, 'api-config.js'),
  `window.PROPINET_API_BASE_URL = ${JSON.stringify(apiBaseUrl)};\n`
);

if (!apiBaseUrl) {
  console.warn('PUBLIC_API_BASE_URL is not set; the frontend will use same-origin /api.');
}

console.log(`Built Netlify frontend in ${path.relative(root, output)}.`);
