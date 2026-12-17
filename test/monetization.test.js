const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const vm = require('node:vm');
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

test('advertisements normalize mixed timestamps and include start but exclude end boundaries', async () => {
  const database = new Database(':memory:');
  try {
    database.exec(`
      CREATE TABLE promotional_campaigns (
        id INTEGER PRIMARY KEY, title TEXT, description TEXT, image_url TEXT,
        destination_url TEXT, placement TEXT, status TEXT, starts_at TEXT,
        ends_at TEXT, created_at TEXT
      )
    `);
    const insert = database.prepare(`
      INSERT INTO promotional_campaigns
        (title, status, starts_at, ends_at, created_at)
      VALUES (?, 'active', ?, ?, '2026-01-01')
    `);
    insert.run('Starts now', '2026-01-01T12:00:00Z', '2026-01-01 12:00:01');
    insert.run('Ends now', '2026-01-01 11:59:59', '2026-01-01T12:00:00Z');
    insert.run('Starts later', '2026-01-01 12:00:01', '2026-01-01T13:00:00Z');
    insert.run('Offset active', '2026-01-01T12:30:00+01:00', '2026-01-01T12:30:00-01:00');
    insert.run('Offset expired', '2026-01-01T10:00:00Z', '2026-01-01T12:30:00+01:00');

    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'monetization.js'), 'utf8');
    const start = source.indexOf("router.get('/monetization/advertisements'");
    const end = source.indexOf("\nrouter.post('/monetization/campaigns'", start);
    assert.ok(start !== -1 && end !== -1);
    let handler;
    vm.runInNewContext(source.slice(start, end), {
      router: { get: (_route, callback) => { handler = callback; } },
      asyncHandler: callback => callback,
      authDatabaseAdapter: {
        all: (_database, sql, parameters) => database.prepare(sql).all(...parameters)
      },
      sharedDatabase: database,
      Date: class extends Date {
        constructor() { super('2026-01-01T12:00:00.500Z'); }
      }
    });
    let response;
    await handler({}, { json: body => { response = body; } });
    assert.deepEqual(
      Array.from(response.campaigns, campaign => campaign.title).sort(),
      ['Offset active', 'Starts now']
    );
  } finally {
    database.close();
  }
});

test('monetization supports campaigns and completed-service invoices without false payment confirmations', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-monetization-'));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const databasePath = path.join(directory, 'nested', 'data', 'test.sqlite');
  const serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      JWT_SECRET: randomBytes(32).toString('hex'),
      PORT: String(port),
      DATABASE_PATH: databasePath,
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
  const advertisementDatabase = new Database(databasePath);
  try {
    const insertCampaign = advertisementDatabase.prepare(`
      INSERT INTO promotional_campaigns
        (user_id, title, description, image_url, destination_url, placement, status, starts_at, ends_at)
      VALUES (?, ?, ?, ?, ?, 'home', 'active', ?, ?)
    `);
    insertCampaign.run(
      customerRegistration.body.user.id,
      'Active partner campaign',
      'A currently valid public campaign.',
      'https://advertiser.example.test/active.jpg',
      'https://advertiser.example.test/active',
      '2000-01-01T00:00:00.000Z',
      '2999-01-01T00:00:00.000Z'
    );
    insertCampaign.run(
      customerRegistration.body.user.id,
      'Future partner campaign',
      'A campaign that has not started.',
      'https://advertiser.example.test/future.jpg',
      'https://advertiser.example.test/future',
      '2999-01-01T00:00:00.000Z',
      '2999-02-01T00:00:00.000Z'
    );
    insertCampaign.run(
      customerRegistration.body.user.id,
      'Expired partner campaign',
      'A campaign that has already ended.',
      'https://advertiser.example.test/expired.jpg',
      'https://advertiser.example.test/expired',
      '2000-01-01T00:00:00.000Z',
      '2001-01-01T00:00:00.000Z'
    );
  } finally {
    advertisementDatabase.close();
  }
  const activeAdvertisements = await jsonRequest(baseUrl, '/monetization/advertisements');
  assert.equal(activeAdvertisements.response.status, 200);
  assert.deepEqual(activeAdvertisements.body.campaigns, [{
    id: 1,
    title: 'Active partner campaign',
    description: 'A currently valid public campaign.',
    imageUrl: 'https://advertiser.example.test/active.jpg',
    destinationUrl: 'https://advertiser.example.test/active',
    placement: 'home'
  }]);

  assert.equal((await jsonRequest(baseUrl, '/monetization/transactions/1/receipt')).response.status, 401);
  const missingReceipt = await jsonRequest(baseUrl, '/monetization/transactions/999999/receipt', {
    token: customerToken
  });
  assert.equal(missingReceipt.response.status, 404);
  assert.deepEqual(missingReceipt.body, { message: 'Transaction not found.' });

  const fixtureDatabase = new Database(databasePath);
  let receiptTransactionId;
  let expiredSubscriptionId;
  try {
    const result = fixtureDatabase.prepare(`
      INSERT INTO billing_transactions
        (reference, user_id, type, amount, currency, status, provider, description, receipt_number, paid_at)
      VALUES (?, ?, 'subscription', 2500, 'NGN', 'paid', 'paystack', ?, ?, ?)
    `).run(
      'PG-RECEIPT-TEST',
      customerRegistration.body.user.id,
      'Test subscription receipt',
      'PG-R-20261111-TEST',
      '2026-11-11T00:00:00.000Z'
    );
    receiptTransactionId = Number(result.lastInsertRowid);

    const subscriptionTransaction = fixtureDatabase.prepare(`
      INSERT INTO billing_transactions
        (reference, user_id, type, amount, currency, status, provider, description)
      VALUES (?, ?, 'subscription', 1500, 'NGN', 'paid', 'paystack', ?)
    `).run(
      'PG-EXPIRED-SUBSCRIPTION-TEST',
      providerId,
      'Isolated expired subscription fixture'
    );
    const subscription = fixtureDatabase.prepare(`
      INSERT INTO subscriptions
        (user_id, plan_key, billing_period, status, starts_at, ends_at, transaction_id)
      VALUES (?, 'cleaner', 'monthly', 'active', ?, ?, ?)
    `).run(
      providerId,
      '2000-01-01T00:00:00.000Z',
      '2001-01-01T00:00:00.000Z',
      subscriptionTransaction.lastInsertRowid
    );
    expiredSubscriptionId = Number(subscription.lastInsertRowid);
  } finally {
    fixtureDatabase.close();
  }
  const receipt = await jsonRequest(
    baseUrl,
    `/monetization/transactions/${receiptTransactionId}/receipt`,
    { token: customerToken }
  );
  assert.equal(receipt.response.status, 200);
  assert.deepEqual(receipt.body, {
    receipt: {
      receiptNumber: 'PG-R-20261111-TEST',
      reference: 'PG-RECEIPT-TEST',
      customerName: 'Test Customer',
      customerEmail: 'customer@propinet.test',
      description: 'Test subscription receipt',
      amount: 2500,
      currency: 'NGN',
      paidAt: '2026-11-11T00:00:00.000Z',
      provider: 'paystack'
    }
  });

  const adminLogin = await jsonRequest(baseUrl, '/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@propinet.global', password: 'Admin@1234' })
  });
  assert.equal(adminLogin.response.status, 200);
  const adminToken = adminLogin.body.token;
  const adminReceipt = await jsonRequest(
    baseUrl,
    `/monetization/transactions/${receiptTransactionId}/receipt`,
    { token: adminToken }
  );
  assert.equal(adminReceipt.response.status, 200);
  const receiptFromOtherAccount = await jsonRequest(
    baseUrl,
    `/monetization/transactions/${receiptTransactionId}/receipt`,
    { token: providerToken }
  );
  assert.equal(receiptFromOtherAccount.response.status, 404);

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
  const configurationFailureDatabase = new Database(databasePath);
  try {
    configurationFailureDatabase.exec(`
      CREATE TRIGGER reject_monetization_audit
      BEFORE INSERT ON admin_audit_log
      WHEN NEW.action = 'monetization_configuration_updated'
      BEGIN
        SELECT RAISE(ABORT, 'characterization configuration audit failure');
      END;
    `);
  } finally {
    configurationFailureDatabase.close();
  }
  const failedConfigurationAudit = await jsonRequest(baseUrl, '/admin/monetization/config', {
    method: 'PUT',
    token: adminToken,
    body: JSON.stringify({
      plans: { property_owner: { monthlyPrice: 5100, annualPrice: 51000, currency: 'NGN' } },
      settings: { service_booking_percent: 11 }
    })
  });
  assert.equal(failedConfigurationAudit.response.status, 500);
  const verifyConfigurationCommit = new Database(databasePath);
  try {
    assert.equal(
      verifyConfigurationCommit.prepare(`
        SELECT monthly_price FROM monetization_plans WHERE plan_key = 'property_owner'
      `).get().monthly_price,
      5100
    );
    assert.equal(
      Number(verifyConfigurationCommit.prepare(`
        SELECT setting_value FROM monetization_settings WHERE setting_key = 'service_booking_percent'
      `).get().setting_value),
      11
    );
    assert.equal(
      verifyConfigurationCommit.prepare(`
        SELECT COUNT(*) AS count FROM admin_audit_log
        WHERE action = 'monetization_configuration_updated'
      `).get().count,
      1
    );
    verifyConfigurationCommit.exec('DROP TRIGGER reject_monetization_audit');
  } finally {
    verifyConfigurationCommit.close();
  }
  const restoreConfiguration = await jsonRequest(baseUrl, '/admin/monetization/config', {
    method: 'PUT',
    token: adminToken,
    body: JSON.stringify({
      plans: { property_owner: { monthlyPrice: 5000, annualPrice: 50000, currency: 'NGN' } },
      settings: { service_booking_percent: 10 }
    })
  });
  assert.equal(restoreConfiguration.response.status, 200);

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
  assert.equal(
    accountAfterApproval.body.subscriptions.find(({ id }) => id === expiredSubscriptionId).status,
    'expired'
  );
  const verifySubscriptionCleanup = new Database(databasePath);
  try {
    assert.equal(
      verifySubscriptionCleanup.prepare('SELECT status FROM subscriptions WHERE id = ?')
        .get(expiredSubscriptionId).status,
      'expired'
    );
    verifySubscriptionCleanup.prepare('DELETE FROM subscriptions WHERE id = ?')
      .run(expiredSubscriptionId);
    verifySubscriptionCleanup.prepare(`
      DELETE FROM billing_transactions WHERE reference = ?
    `).run('PG-EXPIRED-SUBSCRIPTION-TEST');
  } finally {
    verifySubscriptionCleanup.close();
  }
  const campaignInvoice = accountAfterApproval.body.transactions.find(item => item.type === 'promotional_campaign');
  assert.equal(campaignInvoice.status, 'due');
  const campaignCancellationFailure = new Database(databasePath);
  try {
    campaignCancellationFailure.exec(`
      CREATE TRIGGER reject_campaign_cancel_audit
      BEFORE INSERT ON admin_audit_log
      WHEN NEW.action = 'promotional_campaign_cancelled'
      BEGIN
        SELECT RAISE(ABORT, 'characterization cancellation audit failure');
      END;
    `);
  } finally {
    campaignCancellationFailure.close();
  }

  const attemptedCheckout = await jsonRequest(baseUrl, '/monetization/checkout', {
    method: 'POST',
    token: providerToken,
    body: JSON.stringify({ transactionId: campaignInvoice.id, consent: true })
  });
  assert.equal(attemptedCheckout.response.status, 503);
  assert.equal(attemptedCheckout.body.transaction, undefined);
  const advertisementsAfterCheckout = await jsonRequest(baseUrl, '/monetization/advertisements');
  assert.equal(advertisementsAfterCheckout.response.status, 200);
  assert.deepEqual(advertisementsAfterCheckout.body.campaigns, activeAdvertisements.body.campaigns);
  const failedCampaignCancellation = await jsonRequest(
    baseUrl,
    `/admin/monetization/campaigns/${campaign.body.campaign.id}/cancel`,
    { method: 'POST', token: adminToken }
  );
  assert.equal(failedCampaignCancellation.response.status, 500);
  const verifyCampaignRollback = new Database(databasePath);
  try {
    assert.equal(
      verifyCampaignRollback.prepare('SELECT status FROM promotional_campaigns WHERE id = ?')
        .get(campaign.body.campaign.id).status,
      'awaiting_payment'
    );
    assert.equal(
      verifyCampaignRollback.prepare('SELECT status FROM billing_transactions WHERE id = ?')
        .get(campaignInvoice.id).status,
      'due'
    );
    verifyCampaignRollback.exec('DROP TRIGGER reject_campaign_cancel_audit');
  } finally {
    verifyCampaignRollback.close();
  }
  const cancelledCampaign = await jsonRequest(
    baseUrl,
    `/admin/monetization/campaigns/${campaign.body.campaign.id}/cancel`,
    { method: 'POST', token: adminToken }
  );
  assert.equal(cancelledCampaign.response.status, 200);
  const verifyCampaignCancellation = new Database(databasePath);
  try {
    assert.equal(
      verifyCampaignCancellation.prepare('SELECT status FROM promotional_campaigns WHERE id = ?')
        .get(campaign.body.campaign.id).status,
      'cancelled'
    );
    assert.equal(
      verifyCampaignCancellation.prepare('SELECT status FROM billing_transactions WHERE id = ?')
        .get(campaignInvoice.id).status,
      'cancelled'
    );
    assert.equal(
      verifyCampaignCancellation.prepare(`
        SELECT COUNT(*) AS count FROM admin_audit_log
        WHERE action = 'promotional_campaign_cancelled'
      `).get().count,
      1
    );
  } finally {
    verifyCampaignCancellation.close();
  }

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
  assert.ok(dashboard.body.plans.some(plan => plan.key === 'free'));
  assert.deepEqual(dashboard.body.subscriptions, []);
  assert.deepEqual(dashboard.body.advertisements, []);
  assert.equal(dashboard.body.revenueByType.length, 1);
  assert.ok(dashboard.body.serviceBookings.some(booking => booking.id === requestId));

  const brokenAdvertisementDatabase = new Database(databasePath);
  try {
    brokenAdvertisementDatabase.exec('ALTER TABLE promotional_campaigns RENAME TO promotional_campaigns_unavailable');
  } finally {
    brokenAdvertisementDatabase.close();
  }
  const failedAdvertisements = await jsonRequest(baseUrl, '/monetization/advertisements');
  assert.equal(failedAdvertisements.response.status, 500);
  assert.deepEqual(failedAdvertisements.body, { message: 'Internal server error.' });
  const restoredAdvertisementDatabase = new Database(databasePath);
  try {
    restoredAdvertisementDatabase.exec('ALTER TABLE promotional_campaigns_unavailable RENAME TO promotional_campaigns');
  } finally {
    restoredAdvertisementDatabase.close();
  }

  const brokenDatabase = new Database(databasePath);
  try {
    brokenDatabase.exec('ALTER TABLE billing_transactions RENAME TO billing_transactions_unavailable');
  } finally {
    brokenDatabase.close();
  }
  const failedReceipt = await jsonRequest(
    baseUrl,
    `/monetization/transactions/${receiptTransactionId}/receipt`,
    { token: customerToken }
  );
  assert.equal(failedReceipt.response.status, 500);
  assert.deepEqual(failedReceipt.body, { message: 'Internal server error.' });
  const restoredDatabase = new Database(databasePath);
  try {
    restoredDatabase.exec('ALTER TABLE billing_transactions_unavailable RENAME TO billing_transactions');
  } finally {
    restoredDatabase.close();
  }

  const brokenCatalogDatabase = new Database(databasePath);
  try {
    brokenCatalogDatabase.exec('ALTER TABLE monetization_settings RENAME TO monetization_settings_unavailable');
  } finally {
    brokenCatalogDatabase.close();
  }
  const failedCatalog = await jsonRequest(baseUrl, '/monetization/catalog');
  assert.equal(failedCatalog.response.status, 500);
  assert.deepEqual(failedCatalog.body, { message: 'Internal server error.' });
  const restoredCatalogDatabase = new Database(databasePath);
  try {
    restoredCatalogDatabase.exec('ALTER TABLE monetization_settings_unavailable RENAME TO monetization_settings');
  } finally {
    restoredCatalogDatabase.close();
  }

  const brokenAdminMonetizationDatabase = new Database(databasePath);
  try {
    brokenAdminMonetizationDatabase.exec('ALTER TABLE ad_campaigns RENAME TO ad_campaigns_unavailable');
  } finally {
    brokenAdminMonetizationDatabase.close();
  }
  const failedAdminMonetization = await jsonRequest(baseUrl, '/admin/monetization', { token: adminToken });
  assert.equal(failedAdminMonetization.response.status, 500);
  assert.deepEqual(failedAdminMonetization.body, { message: 'Internal server error.' });
  const restoredAdminMonetizationDatabase = new Database(databasePath);
  try {
    restoredAdminMonetizationDatabase.exec('ALTER TABLE ad_campaigns_unavailable RENAME TO ad_campaigns');
  } finally {
    restoredAdminMonetizationDatabase.close();
  }
});
