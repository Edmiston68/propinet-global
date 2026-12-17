const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { test } = require('node:test');

const request = (port, route, body, token) => new Promise((resolve, reject) => {
  const payload = JSON.stringify(body);
  const req = http.request({
    host: '127.0.0.1', port, path: route, method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  }, res => {
    let data = '';
    res.setEncoding('utf8');
    res.on('data', chunk => { data += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
  });
  req.on('error', reject);
  req.end(payload);
});

test('reset API uses configured email delivery and invalidates existing sessions', { timeout: 30000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-reset-api-'));
  const serverPath = path.join(__dirname, '..', 'server.js');
  const preload = `
    global.fetch = async (url, options) => {
      if (url !== 'https://api.resend.com/emails') throw new Error('Unexpected provider request');
      process.send(JSON.parse(options.body));
      return { ok: true, status: 200 };
    };
    require(process.env.TEST_SERVER);
  `;
  const child = spawn(process.execPath, ['-e', preload], {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      PORT: '0',
      DATABASE_PATH: path.join(directory, 'isolated.sqlite'),
      JWT_SECRET: randomBytes(32).toString('hex'),
      RESEND_API_KEY: 'synthetic-test-key',
      EMAIL_FROM: 'Reset Test <noreply@example.test>',
      PUBLIC_SITE_URL: 'https://accounts.example.test',
      TEST_SERVER: serverPath
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await exit;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  let port;
  for (let attempt = 0; attempt < 150 && !port; attempt += 1) {
    if (child.exitCode !== null) assert.fail(`Test server exited: ${output}`);
    const match = /API running on http:\/\/localhost:(\d+)/.exec(output);
    if (match) port = Number(match[1]);
    else await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(port, `Test server did not start: ${output}`);
  const registered = await request(port, '/api/auth/register', {
    name: 'Reset Test', email: 'reset@example.test', password: 'original-password'
  });
  assert.equal(registered.status, 201);
  const delivery = once(child, 'message');
  const resetRequest = await request(port, '/api/auth/password-reset/request', { email: 'reset@example.test' });
  assert.equal(resetRequest.status, 200);
  const [message] = await delivery;
  assert.deepEqual(message.to, ['reset@example.test']);
  const token = /#reset=([a-f0-9]{64})/.exec(message.text)?.[1];
  assert.ok(token);
  const confirmation = await request(port, '/api/auth/password-reset/confirm', {
    token, newPassword: '新'.repeat(40)
  });
  assert.equal(confirmation.status, 200);
  assert.equal((await request(port, '/api/auth/password-reset/confirm', {
    token, newPassword: 'another-password'
  })).status, 400);
  assert.equal((await request(port, '/api/auth/logout', {}, registered.body.token)).status, 401);
  assert.equal((await request(port, '/api/auth/login', {
    email: 'reset@example.test', password: '新'.repeat(40)
  })).status, 200);
});
