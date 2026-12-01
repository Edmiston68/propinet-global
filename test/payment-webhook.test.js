const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const Database = require('better-sqlite3');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

// Bind only inside the private test directory, rather than to a reusable TCP port.
const serverBootstrap = `
  const http = require('node:http');
  const originalListen = http.Server.prototype.listen;
  const originalEmit = http.Server.prototype.emit;
  http.Server.prototype.listen = function () {
    this.once('listening', () => {
      process.send({ socketPath: this.address() });
    });
    return originalListen.call(this, process.env.PAYMENT_TEST_SOCKET);
  };
  http.Server.prototype.emit = function (event, ...args) {
    if (event === 'request') args[1].setHeader('X-Payment-Test-Identity', process.env.PAYMENT_TEST_IDENTITY);
    return originalEmit.call(this, event, ...args);
  };
  require(process.argv[1]);
  process.once('disconnect', () => process.emit('SIGTERM'));
  process.channel.unref();
`;

test('payment test server shuts down if its parent disconnects', () => {
  const child = new EventEmitter();
  let channelUnreferenced = false;
  let shutdownRequested = false;
  child.argv = ['', 'server'];
  child.channel = { unref: () => { channelUnreferenced = true; } };
  class Server {}
  vm.runInNewContext(serverBootstrap, {
    process: child,
    require: name => {
      if (name === 'node:http') return { Server };
      assert.equal(name, 'server');
      child.on('SIGTERM', () => { shutdownRequested = true; });
    }
  });
  assert.equal(channelUnreferenced, true);
  child.emit('disconnect');
  assert.equal(shutdownRequested, true);
});

const request = (socketPath, identity, endpoint, {
  token, redirect = 'manual', timeoutMs = 10000, ...options
} = {}) => {
  assert.equal(redirect, 'manual', 'Only manual redirect handling is allowed');
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath,
      path: `/api${endpoint}`,
      method: options.method || 'GET',
      headers: Object.fromEntries(headers),
      signal: AbortSignal.timeout(timeoutMs)
    }, response => {
      response.on('error', reject);
      response.on('aborted', () => reject(new Error('Payment test response was aborted.')));
      if (response.headers['x-payment-test-identity'] !== identity) {
        response.destroy();
        reject(new Error('Unexpected API server identity'));
        return;
      }
      // node:http does not follow redirects; fail rather than accepting one.
      if (response.statusCode >= 300 && response.statusCode < 400) {
        response.resume();
        reject(new Error(`Unexpected API redirect: ${response.statusCode}.`));
        return;
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        try {
          resolve({ response: { status: response.statusCode }, body: JSON.parse(body) });
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.end(options.body);
  });
};

test('payment request helper rejects redirects without contacting their destination', async () => {
  const directory = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), 'propinet-payment-redirect-'));
  const socketPath = path.join(directory, 'redirect.sock');
  const identity = 'payment-redirect-test';
  let destinationRequests = 0;
  const server = http.createServer((req, res) => {
    res.setHeader('X-Payment-Test-Identity', identity);
    if (req.url === '/api/redirect') {
      res.writeHead(302, { Location: '/api/destination' });
      res.end();
      return;
    }
    if (req.url === '/api/destination') {
      destinationRequests += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    await new Promise((resolve, reject) => {
      const onError = error => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(socketPath);
    });

    await assert.rejects(
      request(socketPath, identity, '/redirect'),
      /Unexpected API redirect: 302\./
    );
    assert.equal(destinationRequests, 0);
  } finally {
    if (server.listening) {
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const waitForServerSocket = (child, socketPath) => new Promise((resolve, reject) => {
  const cleanup = () => {
    clearTimeout(timer);
    child.off('message', onMessage);
    child.off('exit', onExit);
    child.off('error', onError);
  };
  const onMessage = message => {
    cleanup();
    if (message?.socketPath !== socketPath) {
      reject(new Error('Payment test server reported an unexpected socket path.'));
      return;
    }
    resolve();
  };
  const onExit = (code, signal) => {
    cleanup();
    reject(new Error(`Payment test server exited before listening: ${signal || code}.`));
  };
  const onError = error => {
    cleanup();
    reject(error);
  };
  const timer = setTimeout(() => {
    cleanup();
    reject(new Error('Payment test server did not start listening within 15 seconds.'));
  }, 15000);
  child.once('message', onMessage);
  child.once('exit', onExit);
  child.once('error', onError);
});

const waitForProcessExit = (child, timeoutMs) => new Promise(resolve => {
  if (child.exitCode !== null || child.signalCode !== null) {
    resolve(true);
    return;
  }

  let timer;
  const onExit = () => {
    clearTimeout(timer);
    resolve(true);
  };
  child.once('exit', onExit);
  timer = setTimeout(() => {
    child.off('exit', onExit);
    resolve(child.exitCode !== null || child.signalCode !== null);
  }, timeoutMs);
});

test('payment webhooks require provider signatures, match invoice values, and apply entitlements once', async t => {
  const directory = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), 'propinet-payment-webhook-'));
  let serverProcess;
  let database;
  let spawnFailed = false;
  let cleanupPromise;
  const childErrors = [];
  const cleanup = () => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      const cleanupErrors = [];
      let databaseClosed = true;
      try {
        database?.close();
      } catch (error) {
        databaseClosed = false;
        cleanupErrors.push(error);
      }

      let exited = !serverProcess || spawnFailed
        || serverProcess.exitCode !== null
        || serverProcess.signalCode !== null;
      if (!exited && serverProcess.pid !== undefined) {
        try {
          serverProcess.kill('SIGTERM');
        } catch (error) {
          cleanupErrors.push(error);
        }
        exited = await waitForProcessExit(serverProcess, 3000);

        if (!exited) {
          try {
            serverProcess.kill('SIGKILL');
          } catch (error) {
            cleanupErrors.push(error);
          }
          exited = await waitForProcessExit(serverProcess, 3000);
        }
      }
      if (serverProcess && !spawnFailed && exited && (serverProcess.exitCode !== 0 || serverProcess.signalCode !== null)) {
        cleanupErrors.push(new Error(
          `Payment test server exited unsuccessfully: ${serverProcess.signalCode || serverProcess.exitCode}.`
        ));
      }

      if (exited && databaseClosed) {
        try {
          fs.rmSync(directory, { recursive: true, force: true });
        } catch (error) {
          cleanupErrors.push(error);
        }
      } else if (!exited) {
        cleanupErrors.push(new Error(
          'Payment test server did not exit; preserving its temporary database directory.'
        ));
      } else {
        cleanupErrors.push(new Error(
          'Payment test database did not close; preserving its temporary directory.'
        ));
      }

      cleanupErrors.push(...childErrors);
      if (cleanupErrors.length) {
        throw new AggregateError(cleanupErrors, 'Payment webhook test cleanup failed.');
      }
    })();
    return cleanupPromise;
  };
  t.after(cleanup);

  const databasePath = path.join(directory, 'test.sqlite');
  const socketPath = path.join(directory, 'server.sock');
  const webhookSecret = crypto.randomBytes(32).toString('hex');
  const identity = crypto.randomBytes(32).toString('hex');
  serverProcess = spawn(process.execPath, ['-e', serverBootstrap, path.join(__dirname, '..', 'server.js')], {
    cwd: directory,
    env: {
      TMPDIR: directory,
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1',
      PORT: '0',
      PAYMENT_TEST_SOCKET: socketPath,
      PAYMENT_TEST_IDENTITY: identity,
      JWT_SECRET: crypto.randomBytes(32).toString('hex'),
      DATABASE_PATH: databasePath,
      ADMIN_EMAIL: 'webhook-admin@propinet.test',
      ADMIN_PASSWORD: 'synthetic-admin-password',
      BILLING_PROVIDER: 'paystack',
      PAYMENTS_ENABLED: 'true',
      PAYMENTS_COMPLIANCE_APPROVED: 'true',
      PAYMENTS_VERIFICATION_TESTED: 'true',
      PAYSTACK_SECRET_KEY: crypto.randomBytes(32).toString('hex'),
      PAYSTACK_WEBHOOK_SECRET: webhookSecret,
      PUBLIC_SITE_URL: 'https://propinet.test',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      TWILIO_ACCOUNT_SID: '',
      TWILIO_AUTH_TOKEN: '',
      TWILIO_FROM_NUMBER: ''
    },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  });
  serverProcess.on('error', error => {
    if (serverProcess.pid === undefined) spawnFailed = true;
    childErrors.push(error);
  });
  let serverErrors = '';
  if (serverProcess.stderr) {
    serverProcess.stderr.setEncoding('utf8');
    serverProcess.stderr.on('data', chunk => { serverErrors += chunk; });
    serverProcess.stderr.on('error', error => { childErrors.push(error); });
  }
  await waitForServerSocket(serverProcess, socketPath);
  const health = await request(socketPath, identity, '/health', { redirect: 'manual' });
  assert.equal(health.response.status, 200, `API server did not start: ${serverErrors}`);
  assert.equal(health.body.ok, true);
  assert.equal(health.body.service, 'propinet-global-api');

  const registration = await request(socketPath, identity, '/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Synthetic Payment Customer',
      email: 'payment-customer@propinet.test',
      password: 'synthetic-customer-password',
      role: 'buyer'
    })
  });
  assert.equal(registration.response.status, 201);

  database = new Database(databasePath);
  const reference = `PG-${crypto.randomUUID()}`;
  const transactionId = database.prepare(`
    INSERT INTO billing_transactions
      (reference, user_id, type, amount, currency, status, provider, description, metadata)
    VALUES (?, ?, 'subscription', 3000, 'NGN', 'pending', 'paystack',
      'Synthetic monthly subscription', ?)
  `).run(
    reference,
    registration.body.user.id,
    JSON.stringify({ planKey: 'property_owner', period: 'monthly' })
  ).lastInsertRowid;
  const payload = {
    event: 'charge.success',
    data: {
      reference,
      id: 987654321,
      amount: 300000,
      currency: 'NGN',
      status: 'success'
    }
  };
  const rawBody = JSON.stringify(payload);
  const sign = body => crypto.createHmac('sha512', webhookSecret).update(body).digest('hex');
  const deliver = (body, signature) => request(socketPath, identity, '/monetization/webhooks/paystack', {
    method: 'POST',
    headers: signature ? { 'x-paystack-signature': signature } : {},
    body
  });
  const transaction = () => database.prepare(`
    SELECT status, provider_reference, receipt_number FROM billing_transactions WHERE id = ?
  `).get(transactionId);
  const subscriptionCount = () => database.prepare(`
    SELECT COUNT(*) AS count FROM subscriptions WHERE transaction_id = ?
  `).get(transactionId).count;

  const unpaidReceipt = await request(
    socketPath,
    identity,
    `/monetization/transactions/${transactionId}/receipt`,
    { token: registration.body.token }
  );
  assert.equal(unpaidReceipt.response.status, 409);

  const invalidSignature = await deliver(rawBody, 'invalid');
  assert.equal(invalidSignature.response.status, 400);
  assert.equal(transaction().status, 'pending');
  assert.equal(subscriptionCount(), 0);

  const wrongAmountPayload = JSON.stringify({
    ...payload,
    data: { ...payload.data, amount: 100 }
  });
  const wrongAmount = await deliver(wrongAmountPayload, sign(wrongAmountPayload));
  assert.equal(wrongAmount.response.status, 400);
  assert.equal(transaction().status, 'pending');
  assert.equal(subscriptionCount(), 0);

  database.exec(`
    CREATE TRIGGER reject_payment_audit
    BEFORE INSERT ON admin_audit_log
    WHEN NEW.action = 'billing_payment_received'
    BEGIN
      SELECT RAISE(ABORT, 'characterization audit failure');
    END;
  `);
  const failedFulfillment = await deliver(rawBody, sign(rawBody));
  assert.equal(failedFulfillment.response.status, 500);
  assert.equal(transaction().status, 'pending');
  assert.equal(subscriptionCount(), 0);
  assert.equal(
    database.prepare(`
      SELECT COUNT(*) AS count FROM admin_audit_log
      WHERE action = 'billing_payment_received' AND details LIKE ?
    `).get(`%${reference}%`).count,
    0
  );
  database.exec('DROP TRIGGER reject_payment_audit');

  const successfulPayment = await deliver(rawBody, sign(rawBody));
  assert.equal(successfulPayment.response.status, 200);
  assert.equal(transaction().status, 'paid');
  assert.equal(transaction().provider_reference, '987654321');
  assert.ok(transaction().receipt_number);
  assert.equal(subscriptionCount(), 1);

  const duplicateDelivery = await deliver(rawBody, sign(rawBody));
  assert.equal(duplicateDelivery.response.status, 200);
  assert.equal(subscriptionCount(), 1);
  assert.equal(
    database.prepare(`
      SELECT COUNT(*) AS count FROM admin_audit_log
      WHERE action = 'billing_payment_received' AND details LIKE ?
    `).get(`%${reference}%`).count,
    1
  );

  const createInvoice = (type, metadata, description) => {
    const invoiceReference = `PG-${crypto.randomUUID()}`;
    const result = database.prepare(`
      INSERT INTO billing_transactions
        (reference, user_id, type, amount, currency, status, provider, description, metadata)
      VALUES (?, ?, ?, 3000, 'NGN', 'pending', 'paystack', ?, ?)
    `).run(
      invoiceReference,
      registration.body.user.id,
      type,
      description,
      JSON.stringify(metadata)
    );
    const eventBody = JSON.stringify({
      event: 'charge.success',
      data: {
        reference: invoiceReference,
        id: Number(result.lastInsertRowid) + 100000,
        amount: 300000,
        currency: 'NGN',
        status: 'success'
      }
    });
    return {
      id: Number(result.lastInsertRowid),
      reference: invoiceReference,
      body: eventBody,
      signature: sign(eventBody)
    };
  };
  const deliverInvoice = invoice => deliver(invoice.body, invoice.signature);
  const invoiceStatus = invoiceId => database.prepare(`
    SELECT status, provider_reference, receipt_number
    FROM billing_transactions WHERE id = ?
  `).get(invoiceId);
  const entitlementCount = (table, invoiceId) => database.prepare(
    `SELECT COUNT(*) AS count FROM ${table} WHERE transaction_id = ?`
  ).get(invoiceId).count;
  const paymentAuditCount = invoiceReference => database.prepare(`
    SELECT COUNT(*) AS count FROM admin_audit_log
    WHERE action = 'billing_payment_received' AND details LIKE ?
  `).get(`%${invoiceReference}%`).count;

  const failedInvoiceTransition = createInvoice(
    'subscription',
    { planKey: 'property_owner', period: 'monthly' },
    'Invoice update rollback characterization'
  );
  database.exec(`
    CREATE TRIGGER reject_paid_invoice
    BEFORE UPDATE OF status ON billing_transactions
    WHEN OLD.id = ${failedInvoiceTransition.id} AND NEW.status = 'paid'
    BEGIN
      SELECT RAISE(ABORT, 'characterization invoice update failure');
    END;
  `);
  assert.equal((await deliverInvoice(failedInvoiceTransition)).response.status, 500);
  assert.equal(invoiceStatus(failedInvoiceTransition.id).status, 'pending');
  assert.equal(entitlementCount('subscriptions', failedInvoiceTransition.id), 0);
  database.exec('DROP TRIGGER reject_paid_invoice');

  const failedSubscription = createInvoice(
    'subscription',
    { planKey: 'property_owner', period: 'monthly' },
    'Subscription rollback characterization'
  );
  database.exec(`
    CREATE TRIGGER reject_subscription_entitlement
    BEFORE INSERT ON subscriptions
    WHEN NEW.transaction_id = ${failedSubscription.id}
    BEGIN
      SELECT RAISE(ABORT, 'characterization subscription failure');
    END;
  `);
  assert.equal((await deliverInvoice(failedSubscription)).response.status, 500);
  assert.equal(invoiceStatus(failedSubscription.id).status, 'pending');
  assert.equal(entitlementCount('subscriptions', failedSubscription.id), 0);
  assert.equal(paymentAuditCount(failedSubscription.reference), 0);
  database.exec('DROP TRIGGER reject_subscription_entitlement');
  const concurrentSubscriptionDeliveries = await Promise.all([
    deliverInvoice(failedSubscription),
    deliverInvoice(failedSubscription)
  ]);
  assert.deepEqual(concurrentSubscriptionDeliveries.map(result => result.response.status), [200, 200]);
  assert.equal(invoiceStatus(failedSubscription.id).status, 'paid');
  assert.equal(entitlementCount('subscriptions', failedSubscription.id), 1);
  assert.equal(paymentAuditCount(failedSubscription.reference), 1);

  const listingResult = database.prepare(`
    INSERT INTO listings (title, type, location, description, status, owner_id)
    VALUES ('Webhook test listing', 'sale', 'Test location', 'Synthetic webhook fixture.', 'active', ?)
  `).run(registration.body.user.id);
  const adInvoice = createInvoice(
    'featured_ad',
    { listingId: Number(listingResult.lastInsertRowid), advertisementType: 'property', durationDays: 30 },
    'Advertisement entitlement characterization'
  );
  const adCampaignResult = database.prepare(`
    INSERT INTO ad_campaigns (user_id, listing_id, advertisement_type, transaction_id)
    VALUES (?, ?, 'property', ?)
  `).run(registration.body.user.id, listingResult.lastInsertRowid, adInvoice.id);
  database.exec(`
    CREATE TRIGGER reject_listing_feature
    BEFORE UPDATE OF is_featured ON listings
    WHEN OLD.id = ${Number(listingResult.lastInsertRowid)} AND NEW.is_featured = 1
    BEGIN
      SELECT RAISE(ABORT, 'characterization listing entitlement failure');
    END;
  `);
  assert.equal((await deliverInvoice(adInvoice)).response.status, 500);
  assert.equal(invoiceStatus(adInvoice.id).status, 'pending');
  assert.equal(
    database.prepare('SELECT status FROM ad_campaigns WHERE id = ?').get(adCampaignResult.lastInsertRowid).status,
    'pending'
  );
  assert.equal(
    database.prepare('SELECT is_featured FROM listings WHERE id = ?').get(listingResult.lastInsertRowid).is_featured,
    0
  );
  assert.equal(paymentAuditCount(adInvoice.reference), 0);
  database.exec('DROP TRIGGER reject_listing_feature');
  const concurrentAdDeliveries = await Promise.all([
    deliverInvoice(adInvoice),
    deliverInvoice(adInvoice)
  ]);
  assert.deepEqual(concurrentAdDeliveries.map(result => result.response.status), [200, 200]);
  assert.equal(invoiceStatus(adInvoice.id).status, 'paid');
  assert.equal(
    database.prepare('SELECT status FROM ad_campaigns WHERE id = ?').get(adCampaignResult.lastInsertRowid).status,
    'active'
  );
  assert.equal(
    database.prepare('SELECT is_featured FROM listings WHERE id = ?').get(listingResult.lastInsertRowid).is_featured,
    1
  );
  assert.equal(paymentAuditCount(adInvoice.reference), 1);

  const promoInvoice = createInvoice(
    'promotional_campaign',
    { durationDays: 30 },
    'Promotional entitlement characterization'
  );
  const promoCampaignResult = database.prepare(`
    INSERT INTO promotional_campaigns
      (user_id, title, description, image_url, destination_url, placement, status, transaction_id)
    VALUES (?, 'Webhook campaign', 'Synthetic campaign fixture.', 'https://propinet.test/image',
      'https://propinet.test/', 'home', 'awaiting_payment', ?)
  `).run(registration.body.user.id, promoInvoice.id);
  database.prepare('UPDATE billing_transactions SET metadata = ? WHERE id = ?')
    .run(JSON.stringify({
      campaignId: Number(promoCampaignResult.lastInsertRowid),
      durationDays: 30
    }), promoInvoice.id);
  database.exec(`
    CREATE TRIGGER reject_promotional_entitlement
    BEFORE UPDATE OF status ON promotional_campaigns
    WHEN OLD.id = ${Number(promoCampaignResult.lastInsertRowid)} AND NEW.status = 'active'
    BEGIN
      SELECT RAISE(ABORT, 'characterization promotional entitlement failure');
    END;
  `);
  assert.equal((await deliverInvoice(promoInvoice)).response.status, 500);
  assert.equal(invoiceStatus(promoInvoice.id).status, 'pending');
  assert.equal(
    database.prepare('SELECT status FROM promotional_campaigns WHERE id = ?')
      .get(promoCampaignResult.lastInsertRowid).status,
    'awaiting_payment'
  );
  assert.equal(paymentAuditCount(promoInvoice.reference), 0);
  database.exec('DROP TRIGGER reject_promotional_entitlement');
  const concurrentPromoDeliveries = await Promise.all([
    deliverInvoice(promoInvoice),
    deliverInvoice(promoInvoice)
  ]);
  assert.deepEqual(concurrentPromoDeliveries.map(result => result.response.status), [200, 200]);
  assert.equal(invoiceStatus(promoInvoice.id).status, 'paid');
  assert.equal(
    database.prepare('SELECT status FROM promotional_campaigns WHERE id = ?')
      .get(promoCampaignResult.lastInsertRowid).status,
    'active'
  );
  assert.equal(paymentAuditCount(promoInvoice.reference), 1);

  const paidReceipt = await request(
    socketPath,
    identity,
    `/monetization/transactions/${transactionId}/receipt`,
    { token: registration.body.token }
  );
  assert.equal(paidReceipt.response.status, 200);
  assert.equal(paidReceipt.body.receipt.amount, 3000);
  assert.equal(paidReceipt.body.receipt.currency, 'NGN');
});
