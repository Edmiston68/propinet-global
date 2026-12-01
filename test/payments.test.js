const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { paymentConfiguration, verifyWebhook } = require('../src/payments');

const paymentEnvironment = [
  'BILLING_PROVIDER',
  'PAYMENTS_ENABLED',
  'PAYMENTS_COMPLIANCE_APPROVED',
  'PAYMENTS_VERIFICATION_TESTED',
  'PAYSTACK_SECRET_KEY',
  'PAYSTACK_WEBHOOK_SECRET',
  'PUBLIC_SITE_URL',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET'
];

const preserveEnvironment = t => {
  const previous = Object.fromEntries(paymentEnvironment.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
};

test('Paystack cannot activate until credentials, compliance, webhook, and verification are configured', t => {
  preserveEnvironment(t);
  process.env.BILLING_PROVIDER = 'paystack';
  process.env.PAYMENTS_ENABLED = 'true';
  process.env.PAYMENTS_COMPLIANCE_APPROVED = 'true';
  process.env.PAYMENTS_VERIFICATION_TESTED = 'false';
  process.env.PAYSTACK_SECRET_KEY = 'test-secret-key';
  process.env.PAYSTACK_WEBHOOK_SECRET = 'test-webhook-secret';
  process.env.PUBLIC_SITE_URL = 'https://propinet.example.test';

  const waiting = paymentConfiguration();
  assert.equal(waiting.enabled, false);
  assert.equal(waiting.verificationTested, false);

  process.env.PAYMENTS_VERIFICATION_TESTED = 'true';
  const ready = paymentConfiguration();
  assert.equal(ready.enabled, true);
  assert.equal(ready.provider, 'paystack');
});

test('Paystack webhook events require a valid HMAC and report NGN amounts in naira', t => {
  preserveEnvironment(t);
  const secret = 'monetization-webhook-test-secret';
  process.env.PAYSTACK_WEBHOOK_SECRET = secret;
  const rawBody = Buffer.from(JSON.stringify({
    event: 'charge.success',
    data: {
      reference: 'PG-test-reference',
      id: 12345,
      amount: 1250000,
      currency: 'NGN',
      status: 'success'
    }
  }));
  const signature = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');

  assert.deepEqual(verifyWebhook('paystack', rawBody, signature), {
    reference: 'PG-test-reference',
    providerReference: '12345',
    amount: 12500,
    currency: 'NGN',
    successful: true
  });
  assert.throws(() => verifyWebhook('paystack', rawBody, 'invalid-signature'), /signature verification failed/);
});

test('Stripe international checkout requires credentials, a signed webhook, and explicit activation', t => {
  preserveEnvironment(t);
  process.env.BILLING_PROVIDER = 'stripe';
  process.env.PAYMENTS_ENABLED = 'true';
  process.env.PAYMENTS_COMPLIANCE_APPROVED = 'true';
  process.env.PAYMENTS_VERIFICATION_TESTED = 'true';
  process.env.STRIPE_SECRET_KEY = 'test-secret-key';
  process.env.STRIPE_WEBHOOK_SECRET = 'test-webhook-secret';
  process.env.PUBLIC_SITE_URL = 'https://propinet.example.test';

  assert.equal(paymentConfiguration().enabled, true);

  const timestamp = Math.floor(Date.now() / 1000);
  const rawBody = Buffer.from(JSON.stringify({
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_reference',
        client_reference_id: 'PG-test-reference',
        amount_total: 2500,
        currency: 'usd',
        payment_status: 'paid'
      }
    }
  }));
  const signature = crypto.createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET)
    .update(`${timestamp}.${rawBody.toString('utf8')}`)
    .digest('hex');

  assert.deepEqual(verifyWebhook('stripe', rawBody, `t=${timestamp},v1=${signature}`), {
    reference: 'PG-test-reference',
    providerReference: 'cs_test_reference',
    amount: 25,
    currency: 'USD',
    successful: true
  });
  assert.throws(() => verifyWebhook('stripe', rawBody, `t=${timestamp},v1=invalid`), /signature verification failed/);
});

test('Stripe signatures enforce the five-minute timestamp tolerance', t => {
  preserveEnvironment(t);
  const secret = 'stripe-timestamp-test-secret';
  process.env.STRIPE_WEBHOOK_SECRET = secret;
  const now = 1700000000;
  t.mock.method(Date, 'now', () => now * 1000);
  const rawBody = Buffer.from(JSON.stringify({
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_timestamp',
        client_reference_id: 'PG-test-timestamp',
        amount_total: 2500,
        currency: 'usd',
        payment_status: 'paid'
      }
    }
  }));
  const signature = timestamp => {
    const digest = crypto.createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody.toString('utf8')}`)
      .digest('hex');
    return `t=${timestamp},v1=${digest}`;
  };

  for (const timestamp of [now - 300, now, now + 300]) {
    assert.equal(verifyWebhook('stripe', rawBody, signature(timestamp)).successful, true);
  }
  for (const timestamp of [now - 301, now + 301]) {
    assert.throws(
      () => verifyWebhook('stripe', rawBody, signature(timestamp)),
      /signature verification failed/
    );
  }
  assert.throws(
    () => verifyWebhook('stripe', rawBody, `t=${now},v1=${'0'.repeat(64)}`),
    /signature verification failed/
  );
});
