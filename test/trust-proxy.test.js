const assert = require('node:assert/strict');
const http = require('node:http');
const Module = require('node:module');
const path = require('node:path');
const express = require('express');
const { test } = require('node:test');
const { parseTrustProxySetting } = require('../src/runtime-environment');

const startIpServer = async (trustProxy) => {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.get('/ip', (req, res) => res.json({ ip: req.ip }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  return {
    server,
    port: server.address().port
  };
};

const request = ({ port, localAddress = '127.0.0.1', forwardedFor }) => new Promise((resolve, reject) => {
  const headers = {};
  if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
  const req = http.request({
    host: '127.0.0.1',
    port,
    localAddress,
    path: '/ip',
    headers
  }, res => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', chunk => { body += chunk; });
    res.on('end', () => resolve({
      status: res.statusCode,
      body: JSON.parse(body)
    }));
  });
  req.on('error', reject);
  req.end();
});

const closeServer = server => new Promise((resolve, reject) => {
  server.close(error => error ? reject(error) : resolve());
});

test('TRUST_PROXY accepts only bounded hop counts or explicit proxy IP/CIDR entries', () => {
  assert.equal(parseTrustProxySetting(undefined), false);
  assert.equal(parseTrustProxySetting(''), false);
  assert.equal(parseTrustProxySetting('0'), 0);
  assert.equal(parseTrustProxySetting('2'), 2);
  assert.deepEqual(parseTrustProxySetting('127.0.0.1, 192.0.2.0/24, 2001:db8:1234::/48'), [
    '127.0.0.1',
    '192.0.2.0/24',
    '2001:db8:1234::/48'
  ]);

  for (const setting of [
    ' ',
    'true',
    'false',
    '*',
    'loopback',
    '-1',
    '+1',
    '1.5',
    '11',
    '999999999999999999999999',
    '127.0.0.1,',
    ',127.0.0.1',
    '127.0.0.1,127.0.0.1',
    'not-an-ip',
    '0.0.0.0',
    '::',
    '0.0.0.0/0',
    '::/0',
    '192.0.2.0/15',
    '2001:db8::/47',
    '192.0.2.1/33',
    '2001:db8::/129',
    '192.0.2.1/not-a-prefix',
    '192.0.2.1/24/extra'
  ]) {
    assert.throws(() => parseTrustProxySetting(setting), undefined, setting);
  }
});

test('Express derives the socket IP by default and ignores forwarded headers from untrusted peers', async t => {
  const { server, port } = await startIpServer(parseTrustProxySetting(undefined));
  t.after(() => closeServer(server));

  const actualClient = await request({ port, localAddress: '127.0.0.2' });
  assert.equal(actualClient.status, 200);
  assert.equal(actualClient.body.ip, '127.0.0.2');

  const spoofedHeader = await request({
    port,
    localAddress: '127.0.0.2',
    forwardedFor: '198.51.100.123'
  });
  assert.equal(spoofedHeader.status, 200);
  assert.equal(spoofedHeader.body.ip, '127.0.0.2');
});

test('Express trusts only the configured proxy and derives the client from the rightmost trusted hop', async t => {
  const { server, port } = await startIpServer(parseTrustProxySetting('1'));
  t.after(() => closeServer(server));

  const numericHop = await request({
    port,
    localAddress: '127.0.0.1',
    forwardedFor: '198.51.100.123, 203.0.113.45'
  });
  assert.equal(numericHop.status, 200);
  assert.equal(numericHop.body.ip, '203.0.113.45');

  const { server: trustedServer, port: trustedPort } = await startIpServer(
    parseTrustProxySetting('127.0.0.1, 192.0.2.0/24')
  );
  t.after(() => closeServer(trustedServer));
  const trustedProxyChain = await request({
    port: trustedPort,
    localAddress: '127.0.0.1',
    forwardedFor: '198.51.100.123, 203.0.113.45'
  });
  assert.equal(trustedProxyChain.status, 200);
  assert.equal(trustedProxyChain.body.ip, '203.0.113.45');

  const untrustedPeer = await request({
    port: trustedPort,
    localAddress: '127.0.0.2',
    forwardedFor: '198.51.100.123'
  });
  assert.equal(untrustedPeer.status, 200);
  assert.equal(untrustedPeer.body.ip, '127.0.0.2');
});

test('authentication registration rate limits use independent actual client IPs', async t => {
  const buckets = new Map();
  const rateLimitDb = {
    prepare(sql) {
      if (sql.includes('INSERT INTO auth_rate_limits')) {
        return {
          run(key, now, windowMs) {
            const previous = buckets.get(key);
            buckets.set(key, previous && previous.window_started_at > now - windowMs
              ? { attempts: previous.attempts + 1, window_started_at: previous.window_started_at }
              : { attempts: 1, window_started_at: now });
          }
        };
      }
      if (sql.includes('SELECT attempts FROM auth_rate_limits')) {
        return { get: key => buckets.get(key) };
      }
      if (sql.includes('DELETE FROM auth_rate_limits WHERE bucket_key')) {
        return { run: key => buckets.delete(key) };
      }
      if (sql.includes('DELETE FROM auth_rate_limits WHERE window_started_at')) {
        return {
          run(cutoff) {
            for (const [key, bucket] of buckets) {
              if (bucket.window_started_at <= cutoff) buckets.delete(key);
            }
          }
        };
      }
      throw new Error(`Unexpected authentication rate-limit query: ${sql}`);
    }
  };
  const rateLimitModule = path.resolve(__dirname, '../src/auth-rate-limit.js');
  const originalLoad = Module._load;
  let createAuthRateLimits;
  try {
    Module._load = function(requestName, parent, isMain) {
      if (requestName === './db' && parent?.filename === rateLimitModule) return rateLimitDb;
      return originalLoad.call(this, requestName, parent, isMain);
    };
    ({ createAuthRateLimits } = require(rateLimitModule));
  } finally {
    Module._load = originalLoad;
  }

  const app = express();
  app.set('trust proxy', parseTrustProxySetting(undefined));
  const limits = createAuthRateLimits();
  app.use(express.json());
  app.post('/register', limits.register, (req, res) => res.status(201).json({ ip: req.ip }));
  app.post('/login', limits.login, (req, res) => res.status(req.body.success ? 200 : 401).json({ ip: req.ip }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => closeServer(server));
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = server.address().port;

  const registerFrom = (localAddress, forwardedFor) => new Promise((resolve, reject) => {
    const headers = {};
    if (forwardedFor) headers['X-Forwarded-For'] = forwardedFor;
    const req = http.request({
      host: '127.0.0.1',
      port,
      localAddress,
      method: 'POST',
      path: '/register',
      headers
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end();
  });

  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal((await registerFrom('127.0.0.1', '198.51.100.1')).status, 201);
  }
  assert.equal((await registerFrom('127.0.0.1', '203.0.113.99')).status, 429);

  const otherClient = await registerFrom('127.0.0.2', '198.51.100.1');
  assert.equal(otherClient.status, 201);
  assert.equal(otherClient.body.ip, '127.0.0.2');

  const loginFrom = (localAddress, success = false) => new Promise((resolve, reject) => {
    const body = JSON.stringify({ email: 'account@propinet.test', password: 'invalid', success });
    const req = http.request({
      host: '127.0.0.1',
      port,
      localAddress,
      method: 'POST',
      path: '/login',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(body);
  });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal(await loginFrom('127.0.0.1'), 401);
  }
  assert.equal(await loginFrom('127.0.0.1'), 429);
  assert.equal(await loginFrom('127.0.0.2'), 401);
});
