const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { addBillingPeriod } = require('../src/billing-period');

const availablePort = async () => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
};

const jsonRequest = async (baseUrl, endpoint, { token, ...options } = {}) => {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${baseUrl}/api${endpoint}`, { ...options, headers });
  return { response, body: await response.json() };
};

test('billing periods clamp month-end and leap-day dates without skipping a month', () => {
  assert.equal(addBillingPeriod('2025-01-31T12:30:00.000Z', 'monthly'), '2025-02-28T12:30:00.000Z');
  assert.equal(addBillingPeriod('2024-01-31T12:30:00.000Z', 'monthly'), '2024-02-29T12:30:00.000Z');
  assert.equal(addBillingPeriod('2024-02-29T12:30:00.000Z', 'annual'), '2025-02-28T12:30:00.000Z');
  assert.equal(addBillingPeriod('2025-12-31T12:30:00.000Z', 'monthly'), '2026-01-31T12:30:00.000Z');
});

test('monetization supports campaigns and completed-service invoices without false payment confirmations', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-monetization-'));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      JWT_SECRET: randomBytes(32).toString('hex'),
      PORT: String(port),
      DATABASE_PATH: path.join(directory, 'nested', 'data', 'test.sqlite'),
      ADMIN_EMAIL: 'admin@propinet.global',
      ADMIN_PASSWORD: 'Admin@1234',
      PAYMENTS_ENABLED: 'false',
      PAYMENTS_COMPLIANCE_APPROVED: 'false',
      PAYMENTS_VERIFICATION_TESTED: 'false',
      BILLING_PROVIDER: '',
      PAYSTACK_SECRET_KEY: '',
      PAYSTACK_WEBHOOK_SECRET: '',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      TWILIO_ACCOUNT_SID: '',
      TWILIO_AUTH_TOKEN: '',
      TWILIO_FROM_NUMBER: ''
    },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let serverErrors = '';
  serverProcess.stderr.setEncoding('utf8');
  serverProcess.stderr.on('data', chunk => { serverErrors += chunk; });
  t.after(async () => {
    if (serverProcess.exitCode === null) {
      const exited = once(serverProcess, 'exit');
      serverProcess.kill('SIGTERM');
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (serverProcess.exitCode !== null) break;
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      ready = response.ok;
      if (ready) break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  assert.equal(ready, true, `API server did not start: ${serverErrors}`);

  const catalog = await jsonRequest(baseUrl, '/monetization/catalog');
  assert.equal(catalog.response.status, 200);
  assert.equal(catalog.body.payments.enabled, false);
  assert.ok(catalog.body.plans.some(plan => plan.key === 'free' && plan.monthlyPrice === 0));
  assert.ok(catalog.body.plans.some(plan => plan.key === 'property_owner'
    && plan.monthlyPrice === 3000 && plan.annualPrice === 30000 && plan.currency === 'NGN'));
  assert.ok(catalog.body.plans.some(plan => plan.key === 'cleaner' && plan.monthlyPrice === 1500));
  assert.ok(catalog.body.plans.some(plan => plan.key === 'mechanic' && plan.monthlyPrice === 2500));
  assert.deepEqual((await jsonRequest(baseUrl, '/monetization/advertisements')).body.campaigns, []);

  const providerRegistration = await jsonRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Test Cleaner',
      email: 'cleaner@propinet.test',
      password: 'strong-test-password',
      role: 'cleaner'
    })
  });
  assert.equal(providerRegistration.response.status, 201);
  const providerToken = providerRegistration.body.token;
  const providerId = providerRegistration.body.user.id;

  const customerRegistration = await jsonRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Test Customer',
      email: 'customer@propinet.test',
      password: 'strong-test-password',
      role: 'buyer'
    })
  });
  assert.equal(customerRegistration.response.status, 201);
  const customerToken = customerRegistration.body.token;

  const adminLogin = await jsonRequest(baseUrl, '/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@propinet.global', password: 'Admin@1234' })
  });
  assert.equal(adminLogin.response.status, 200);
  const adminToken = adminLogin.body.token;

  const listing = await jsonRequest(baseUrl, '/listings', {
    method: 'POST',
    token: providerToken,
    body: JSON.stringify({
      title: 'Test cleaning service',
      type: 'cleaning',
      location: 'Lagos',
      price: 50000,
      description: 'Cleaning service used by monetization integration tests.',
      owner: 'Test Cleaner',
      contact: '2348012345678'
    })
  });
  assert.equal(listing.response.status, 201);
  const verified = await jsonRequest(baseUrl, `/admin/listings/${listing.body.listing.id}/verify`, {
    method: 'POST',
    token: adminToken
  });
  assert.equal(verified.response.status, 200);

  const serviceRequest = await jsonRequest(baseUrl, '/cleaning-requests', {
    method: 'POST',
    token: customerToken,
    body: JSON.stringify({
      listingId: listing.body.listing.id,
      location: 'Lagos',
      details: 'Post-renovation cleaning'
    })
  });
  assert.equal(serviceRequest.response.status, 201);
  const requestId = serviceRequest.body.request.id;
  const acknowledged = await jsonRequest(baseUrl, `/cleaning-requests/${requestId}`, {
    method: 'PATCH',
    token: providerToken,
    body: JSON.stringify({ status: 'acknowledged' })
  });
  assert.equal(acknowledged.response.status, 200);
  const unconfirmedCompletion = await jsonRequest(baseUrl, `/cleaning-requests/${requestId}`, {
    method: 'PATCH',
    token: providerToken,
    body: JSON.stringify({ status: 'completed' })
  });
  assert.equal(unconfirmedCompletion.response.status, 403);
  const completed = await jsonRequest(baseUrl, `/cleaning-requests/${requestId}`, {
    method: 'PATCH',
    token: customerToken,
    body: JSON.stringify({ status: 'completed' })
  });
  assert.equal(completed.response.status, 200);

  const configuration = await jsonRequest(baseUrl, '/admin/monetization/config', {
    method: 'PUT',
    token: adminToken,
    body: JSON.stringify({
      plans: { property_owner: { monthlyPrice: 5000, annualPrice: 50000, currency: 'NGN' } },
      settings: { service_booking_percent: 10, promotional_campaign_monthly: 25000 }
    })
  });
  assert.equal(configuration.response.status, 200);
  assert.equal(configuration.body.plans.find(plan => plan.key === 'property_owner').monthlyPrice, 5000);
  assert.equal(configuration.body.settings.service_booking_percent, 10);

  const campaign = await jsonRequest(baseUrl, '/monetization/campaigns', {
    method: 'POST',
    token: providerToken,
    body: JSON.stringify({
      title: 'Test partner campaign',
      description: 'A reviewed property services campaign.',
      imageUrl: 'https://advertiser.example.test/campaign.jpg',
      destinationUrl: 'https://advertiser.example.test/',
      placement: 'home'
    })
  });
  assert.equal(campaign.response.status, 201);
  assert.equal(campaign.body.campaign.status, 'review');

  const campaignReview = await jsonRequest(baseUrl, `/admin/monetization/campaigns/${campaign.body.campaign.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ decision: 'approved' })
  });
  assert.equal(campaignReview.response.status, 200);
  const accountAfterApproval = await jsonRequest(baseUrl, '/monetization/account', { token: providerToken });
  assert.equal(accountAfterApproval.body.campaigns[0].status, 'awaiting_payment');
  const campaignInvoice = accountAfterApproval.body.transactions.find(item => item.type === 'promotional_campaign');
  assert.equal(campaignInvoice.status, 'due');

  const attemptedCheckout = await jsonRequest(baseUrl, '/monetization/checkout', {
    method: 'POST',
    token: providerToken,
    body: JSON.stringify({ transactionId: campaignInvoice.id, consent: true })
  });
  assert.equal(attemptedCheckout.response.status, 503);
  assert.equal(attemptedCheckout.body.transaction, undefined);
  assert.deepEqual((await jsonRequest(baseUrl, '/monetization/advertisements')).body.campaigns, []);

  const serviceInvoice = await jsonRequest(baseUrl, '/admin/monetization/charges', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      type: 'service_booking_commission',
      userId: providerId,
      serviceRequestId: requestId,
      principalAmount: 100000,
      description: 'Commission for completed cleaning service'
    })
  });
  assert.equal(serviceInvoice.response.status, 201);
  assert.equal(serviceInvoice.body.transaction.amount, 10000);
  assert.equal(serviceInvoice.body.transaction.status, 'due');

  const mismatchedProvider = await jsonRequest(baseUrl, '/admin/monetization/charges', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      type: 'service_booking_commission',
      userId: customerRegistration.body.user.id,
      serviceRequestId: requestId,
      principalAmount: 100000,
      description: 'Invalid provider invoice'
    })
  });
  assert.equal(mismatchedProvider.response.status, 400);

  const dashboard = await jsonRequest(baseUrl, '/admin/monetization', { token: adminToken });
  assert.equal(dashboard.response.status, 200);
  assert.equal(dashboard.body.revenueByType.length, 0);
  assert.ok(dashboard.body.serviceBookings.some(booking => booking.id === requestId));
});
