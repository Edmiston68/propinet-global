const crypto = require('node:crypto');

const supportedProviders = new Set(['paystack', 'stripe']);
const supportedCurrencies = new Set(['NGN', 'USD', 'GBP', 'EUR']);

const getPublicSiteUrl = () => {
  const value = String(process.env.PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
  if (!value) return null;
  try {
    const url = new URL(value);
    const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if (
      (url.protocol !== 'https:' && !localHttp)
      || url.username
      || url.password
      || url.pathname !== '/'
      || url.search
      || url.hash
    ) return null;
    return url.origin;
  } catch {
    return null;
  }
};

const paymentConfiguration = () => {
  const provider = String(process.env.BILLING_PROVIDER || '').trim().toLowerCase();
  const providerSupported = supportedProviders.has(provider);
  const credentialsConfigured = provider === 'paystack'
    ? Boolean(process.env.PAYSTACK_SECRET_KEY)
    : provider === 'stripe'
      ? Boolean(process.env.STRIPE_SECRET_KEY)
      : false;
  const webhookConfigured = provider === 'paystack'
    ? Boolean(process.env.PAYSTACK_WEBHOOK_SECRET || process.env.PAYSTACK_SECRET_KEY)
    : provider === 'stripe'
      ? Boolean(process.env.STRIPE_WEBHOOK_SECRET)
      : false;
  const complianceApproved = process.env.PAYMENTS_COMPLIANCE_APPROVED === 'true';
  const verificationTested = process.env.PAYMENTS_VERIFICATION_TESTED === 'true';
  const siteConfigured = Boolean(getPublicSiteUrl());
  const enabled = process.env.PAYMENTS_ENABLED === 'true'
    && providerSupported
    && credentialsConfigured
    && webhookConfigured
    && verificationTested
    && complianceApproved
    && siteConfigured;

  let reason = 'Payments are disabled until provider credentials and compliance approvals are configured.';
  if (process.env.PAYMENTS_ENABLED === 'true' && !providerSupported) {
    reason = 'Choose a supported BILLING_PROVIDER (Paystack or Stripe) before enabling payments.';
  } else if (process.env.PAYMENTS_ENABLED === 'true' && !credentialsConfigured) {
    reason = 'The selected payment provider credentials are not configured.';
  } else if (process.env.PAYMENTS_ENABLED === 'true' && !webhookConfigured) {
    reason = 'A verified payment webhook secret is required before enabling payments.';
  } else if (process.env.PAYMENTS_ENABLED === 'true' && !verificationTested) {
    reason = 'Complete and document a successful payment verification test before enabling payments.';
  } else if (process.env.PAYMENTS_ENABLED === 'true' && !complianceApproved) {
    reason = 'PAYMENTS_COMPLIANCE_APPROVED must be explicitly set after compliance review.';
  } else if (process.env.PAYMENTS_ENABLED === 'true' && !siteConfigured) {
    reason = 'Configure PUBLIC_SITE_URL as an HTTPS site origin before enabling payments.';
  }

  return {
    enabled,
    provider: providerSupported ? provider : null,
    complianceApproved,
    verificationTested,
    siteConfigured,
    reason
  };
};

const toMinorUnits = (amount) => Math.round(Number(amount) * 100);

const initializePaystack = async ({ transaction, user }) => {
  const siteUrl = getPublicSiteUrl();
  if (!siteUrl) throw new Error('PUBLIC_SITE_URL must be configured as a valid HTTPS site origin before checkout can start.');
  const response = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      email: user.email,
      amount: toMinorUnits(transaction.amount),
      currency: transaction.currency,
      reference: transaction.reference,
      callback_url: `${siteUrl}/?billing=complete`,
      metadata: { transactionReference: transaction.reference }
    })
  });
  const payload = await response.json();
  if (!response.ok || !payload.status || !payload.data?.authorization_url) {
    throw new Error(payload.message || 'The payment provider could not start checkout.');
  }
  return { url: payload.data.authorization_url, providerReference: payload.data.reference || transaction.reference };
};

const initializeStripe = async ({ transaction, user }) => {
  const siteUrl = getPublicSiteUrl();
  if (!siteUrl) throw new Error('PUBLIC_SITE_URL must be configured before Stripe checkout can start.');
  const form = new URLSearchParams({
    mode: 'payment',
    customer_email: user.email,
    client_reference_id: transaction.reference,
    success_url: `${siteUrl}/?billing=complete&reference=${encodeURIComponent(transaction.reference)}`,
    cancel_url: `${siteUrl}/?billing=cancelled&reference=${encodeURIComponent(transaction.reference)}`,
    'line_items[0][price_data][currency]': transaction.currency.toLowerCase(),
    'line_items[0][price_data][unit_amount]': String(toMinorUnits(transaction.amount)),
    'line_items[0][price_data][product_data][name]': transaction.description,
    'line_items[0][quantity]': '1',
    'metadata[transactionReference]': transaction.reference
  });
  const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: form
  });
  const payload = await response.json();
  if (!response.ok || !payload.url) {
    throw new Error(payload.error?.message || 'The payment provider could not start checkout.');
  }
  return { url: payload.url, providerReference: payload.id };
};

const initializeCheckout = async (transaction, user) => {
  const configuration = paymentConfiguration();
  if (!configuration.enabled) throw new Error(configuration.reason);
  if (!supportedCurrencies.has(transaction.currency)
    || (configuration.provider === 'paystack' && transaction.currency !== 'NGN')) {
    throw new Error(`The selected provider does not support ${transaction.currency} in this checkout.`);
  }
  return configuration.provider === 'paystack'
    ? initializePaystack({ transaction, user })
    : initializeStripe({ transaction, user });
};

const safeEqualHex = (provided, expected) => {
  if (!/^[\da-f]+$/i.test(provided) || provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'));
};

const verifyWebhook = (provider, rawBody, signature) => {
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody || '');
  const header = String(signature || '');
  if (!body.length || !header) throw new Error('The signed webhook payload is required.');

  let payload;
  if (provider === 'paystack') {
    const secret = process.env.PAYSTACK_WEBHOOK_SECRET || process.env.PAYSTACK_SECRET_KEY || '';
    const expected = crypto.createHmac('sha512', secret).update(body).digest('hex');
    if (!secret || !safeEqualHex(header, expected)) throw new Error('Payment webhook signature verification failed.');
    payload = JSON.parse(body.toString('utf8'));
    if (payload.event !== 'charge.success') return null;
    return {
      reference: payload.data?.reference,
      providerReference: payload.data?.id ? String(payload.data.id) : payload.data?.reference,
      amount: Number(payload.data?.amount) / 100,
      currency: String(payload.data?.currency || '').toUpperCase(),
      successful: payload.data?.status === 'success'
    };
  }

  if (provider === 'stripe') {
    const secret = process.env.STRIPE_WEBHOOK_SECRET || '';
    const parts = Object.fromEntries(header.split(',').map(part => part.split('=')));
    const timestamp = Number(parts.t);
    if (!secret || !Number.isSafeInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300 || !parts.v1) {
      throw new Error('Payment webhook signature verification failed.');
    }
    const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${body.toString('utf8')}`).digest('hex');
    if (!safeEqualHex(parts.v1, expected)) throw new Error('Payment webhook signature verification failed.');
    payload = JSON.parse(body.toString('utf8'));
    if (payload.type !== 'checkout.session.completed') return null;
    return {
      reference: payload.data?.object?.client_reference_id || payload.data?.object?.metadata?.transactionReference,
      providerReference: payload.data?.object?.id,
      amount: Number(payload.data?.object?.amount_total) / 100,
      currency: String(payload.data?.object?.currency || '').toUpperCase(),
      successful: payload.data?.object?.payment_status === 'paid'
    };
  }

  throw new Error('Unsupported payment provider webhook.');
};

module.exports = { initializeCheckout, paymentConfiguration, verifyWebhook };
