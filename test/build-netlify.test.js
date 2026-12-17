const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const frontendFiles = ['index.html', 'app.js', 'styles.css', 'currency-data.js', 'phone-data.js'];

const createProject = (parentDirectory = os.tmpdir()) => {
  const projectRoot = fs.mkdtempSync(path.join(parentDirectory, 'propinet-netlify-build-'));
  fs.mkdirSync(path.join(projectRoot, 'scripts'));
  fs.copyFileSync(
    path.join(root, 'scripts', 'build-netlify.js'),
    path.join(projectRoot, 'scripts', 'build-netlify.js')
  );
  for (const file of frontendFiles) {
    fs.copyFileSync(path.join(root, file), path.join(projectRoot, file));
  }
  return projectRoot;
};

const runBuild = (projectRoot, output, env = {}) => spawnSync(
  process.execPath,
  ['scripts/build-netlify.js'],
  {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      ...(output === undefined ? {} : { PROPINET_BUILD_OUTPUT: output }),
      PUBLIC_API_BASE_URL: '',
      NETLIFY: '',
      ...env
    }
  }
);

test('Netlify builds require a public API origin and do not remove output on invalid config', (t) => {
  const projectRoot = createProject();
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  const output = path.join(projectRoot, 'dist');
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, 'keep.txt'), 'existing output');

  const result = runBuild(projectRoot, undefined, { NETLIFY: 'true' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /PUBLIC_API_BASE_URL must be set/);
  assert.equal(fs.readFileSync(path.join(output, 'keep.txt'), 'utf8'), 'existing output');
});

test('Netlify build writes the API origin into the project dist directory', (t) => {
  const projectRoot = createProject();
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  const output = path.join(projectRoot, 'dist');

  const result = runBuild(projectRoot, 'dist', {
    NETLIFY: 'true',
    PUBLIC_API_BASE_URL: 'https://api.propinet.example'
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    fs.readFileSync(path.join(output, 'api-config.js'), 'utf8'),
    'window.PROPINET_API_BASE_URL = "https://api.propinet.example";\n'
  );
  for (const file of frontendFiles) {
    assert.deepEqual(
      fs.readFileSync(path.join(output, file)),
      fs.readFileSync(path.join(root, file)),
      `${file} must be included unchanged`
    );
  }
  const html = fs.readFileSync(path.join(output, 'index.html'), 'utf8');
  assert.match(html, /id="countryFilter"/);
  for (const file of ['api-config.js', 'currency-data.js', 'phone-data.js', 'app.js', 'styles.css']) {
    assert.ok(html.includes(`"${file}"`), `${file} must be referenced by the frontend`);
  }

  fs.writeFileSync(path.join(output, 'keep.txt'), 'existing output');
  const invalid = runBuild(projectRoot, 'dist', {
    NETLIFY: 'true',
    PUBLIC_API_BASE_URL: 'https://api.propinet.example/api'
  });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /must be an HTTPS origin/);
  assert.equal(fs.readFileSync(path.join(output, 'keep.txt'), 'utf8'), 'existing output');
});

test('Netlify builds reject loopback API origins', (t) => {
  const projectRoot = createProject();
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  const loopbackOrigins = [
    'http://localhost:3000',
    'https://api.localhost',
    'http://127.0.0.1:3000',
    'https://127.255.255.255',
    'http://127.1:3000',
    'http://[::1]:3000',
    'https://[0:0:0:0:0:0:0:1]',
    'https://[::ffff:127.0.0.1]'
  ];

  for (const origin of loopbackOrigins) {
    const result = runBuild(projectRoot, undefined, {
      NETLIFY: 'true',
      PUBLIC_API_BASE_URL: origin
    });
    assert.notEqual(result.status, 0, `expected ${origin} to be rejected`);
    assert.match(result.stderr, /loopback host/);
  }

  const normalizedMarker = runBuild(projectRoot, undefined, {
    NETLIFY: ' TRUE ',
    PUBLIC_API_BASE_URL: 'https://127.0.0.1'
  });
  assert.notEqual(normalizedMarker.status, 0);
  assert.match(normalizedMarker.stderr, /loopback host/);
});

test('local builds continue to accept loopback HTTP API origins', (t) => {
  const projectRoot = createProject();
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));

  const result = runBuild(projectRoot, undefined, {
    PUBLIC_API_BASE_URL: 'http://localhost:3000'
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    fs.readFileSync(path.join(projectRoot, 'dist', 'api-config.js'), 'utf8'),
    'window.PROPINET_API_BASE_URL = "http://localhost:3000";\n'
  );
});

test('Netlify build accepts only its exact designated dist path', (t) => {
  const projectRoot = createProject();
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  const output = path.join(projectRoot, 'dist');

  const result = runBuild(projectRoot, output, {
    PUBLIC_API_BASE_URL: 'https://api.propinet.example'
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(path.join(output, 'index.html')));
});

test('Netlify build rejects the project root, parents, outside paths, and traversal', (t) => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-netlify-safety-'));
  const projectRoot = createProject(sandbox);
  const outside = path.join(sandbox, 'outside');
  fs.mkdirSync(outside);
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const marker = path.join(outside, 'keep.txt');
  fs.writeFileSync(marker, 'protected');
  const rejectedPaths = [
    projectRoot,
    sandbox,
    outside,
    `${projectRoot}/nested/../dist`
  ];

  for (const output of rejectedPaths) {
    const result = runBuild(projectRoot, output, {
      PUBLIC_API_BASE_URL: 'https://api.propinet.example'
    });
    assert.notEqual(result.status, 0, `expected output path ${output} to be rejected`);
    assert.match(result.stderr, /PROPINET_BUILD_OUTPUT|directory traversal/);
  }
  assert.equal(fs.readFileSync(marker, 'utf8'), 'protected');
});

test('Netlify build rejects a dist symlink without touching its target', (t) => {
  const projectRoot = createProject();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-netlify-symlink-target-'));
  t.after(() => {
    fs.rmSync(projectRoot, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  const marker = path.join(outside, 'keep.txt');
  fs.writeFileSync(marker, 'protected');
  fs.symlinkSync(outside, path.join(projectRoot, 'dist'), 'dir');

  const result = runBuild(projectRoot, undefined, {
    PUBLIC_API_BASE_URL: 'https://api.propinet.example'
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must not be a symbolic link/);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'protected');
  assert.equal(fs.lstatSync(path.join(projectRoot, 'dist')).isSymbolicLink(), true);
});

test('Netlify build rejects a non-directory dist path without removing it', (t) => {
  const projectRoot = createProject();
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  const output = path.join(projectRoot, 'dist');
  fs.writeFileSync(output, 'protected');

  const result = runBuild(projectRoot, undefined, {
    PUBLIC_API_BASE_URL: 'https://api.propinet.example'
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must be a directory/);
  assert.equal(fs.readFileSync(output, 'utf8'), 'protected');
});
