const crypto = require('node:crypto');
const express = require('express');
const db = require('./db');
const { requireAuth, requireAdmin } = require('./auth');
const { initializeCheckout, paymentConfiguration, verifyWebhook } = require('./payments');
const asyncHandler = require('./async-handler');
const { addBillingPeriod } = require('./billing-period');
const authDatabaseAdapter = require('./auth-database');

const router = express.Router();
let sharedDatabase = db;
router.setSharedDatabase = (database) => {
  sharedDatabase = database;
};
const plans = [
  ['free', 'Free', 'all', 0, 0, ['Free registration and basic account', 'Browse and search properties and services', 'Submit listings, enquiries and investment interests']],
  ['property_owner', 'Property Owner', 'property_owner', 3000, 30000, ['Enhanced visibility for active property listings', 'Premium member badge and billing records', 'Optional paid listing promotion']],
  ['agent', 'Property Agent', 'agent', 5000, 50000, ['Enhanced visibility for active listings', 'Premium badge and listing management tools', 'Optional paid listing promotion']],
  ['builder', 'Builder', 'builder', 4000, 40000, ['Premium badge on professional listings', 'Manage service listings and enquiries in one account', 'Optional paid service promotion']],
  ['engineer', 'Engineer', 'engineer', 4000, 40000, ['Premium badge on professional listings', 'Manage service listings and enquiries in one account', 'Optional paid service promotion']],
  ['cleaner', 'Cleaning Professional', 'cleaner', 1500, 15000, ['Premium badge on professional listings', 'Manage cleaning listings and service requests', 'Optional paid service promotion']],
  ['mechanic', 'Mechanic / Technician', 'mechanic', 2500, 25000, ['Premium badge on professional listings', 'Manage service listings and enquiries in one account', 'Optional paid service promotion']],
  ['technician', 'Technician', 'technician', 2000, 20000, ['Premium badge on professional listings', 'Manage service listings and enquiries in one account', 'Optional paid service promotion']],
  ['premium_investor', 'Premium Investor', 'investor', 2500, 25000, ['Premium investor account status and billing management', 'Use existing investor alerts and group features', 'All opportunities remain subject to review and risk disclosure']]
].map(([key, displayName, role, monthlyPrice, annualPrice, benefitList]) => ({
  key,
  displayName,
  role,
  monthlyPrice,
  annualPrice,
  currency: 'NGN',
  benefits: benefitList
}));

const defaultSettings = {
  commission_sale_percent: '0',
  commission_purchase_percent: '0',
  commission_rent_percent: '0',
  commission_lease_percent: '0',
  featured_property_monthly: '0',
  featured_business_monthly: '0',
  featured_professional_service_monthly: '0',
  promotional_campaign_monthly: '0',
  service_booking_percent: '0',
  investment_admin_percent: '0'
};

const settingLabels = {
  commission_sale_percent: 'Property sale commission (%)',
  commission_purchase_percent: 'Property purchase commission (%)',
  commission_rent_percent: 'Rental transaction commission (%)',
  commission_lease_percent: 'Lease transaction commission (%)',
  featured_property_monthly: 'Featured property advertisement (NGN / 30 days)',
  featured_business_monthly: 'Featured business advertisement (NGN / 30 days)',
  featured_professional_service_monthly: 'Featured professional service advertisement (NGN / 30 days)',
  promotional_campaign_monthly: 'Promotional campaign (NGN / 30 days)',
  service_booking_percent: 'Completed service booking commission (%)',
  investment_admin_percent: 'Investment administration fee (%)'
};

const insertPlan = db.prepare(`
  INSERT INTO monetization_plans
    (plan_key, display_name, role, monthly_price, annual_price, currency, benefits)
  VALUES (?, ?, ?, ?, ?, 'NGN', ?)
  ON CONFLICT DO NOTHING
`);
for (const plan of plans) {
  insertPlan.run(
    plan.key,
    plan.displayName,
    plan.role,
    plan.monthlyPrice,
    plan.annualPrice,
    JSON.stringify(plan.benefits)
  );
}
const insertSetting = db.prepare(`
  INSERT INTO monetization_settings (setting_key, setting_value) VALUES (?, ?)
  ON CONFLICT DO NOTHING
`);
for (const [key, value] of Object.entries(defaultSettings)) insertSetting.run(key, value);

const allPlans = () => db.prepare(`
  SELECT plan_key AS key, display_name AS displayName, role, monthly_price AS monthlyPrice,
    annual_price AS annualPrice, currency, benefits, updated_at AS updatedAt
  FROM monetization_plans ORDER BY CASE plan_key WHEN 'free' THEN 0 ELSE 1 END, display_name
`).all().map(plan => ({ ...plan, benefits: JSON.parse(plan.benefits) }));

const allSettings = () => Object.fromEntries(db.prepare(
  'SELECT setting_key, setting_value FROM monetization_settings'
).all().map(({ setting_key: key, setting_value: value }) => [key, Number(value)]));

const paymentStatus = () => ({
  ...paymentConfiguration(),
  investmentFeesCompliant: process.env.INVESTMENT_FEES_COMPLIANCE_APPROVED === 'true'
});

const validId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const amountValue = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const newReference = () => `PG-${crypto.randomUUID()}`;
const parseMetadata = transaction => {
  try {
    return JSON.parse(transaction.metadata || '{}');
  } catch (error) {
    console.error('Could not decode stored billing metadata.', error);
    throw new Error('Stored transaction details could not be read.');
  }
};

const publicTransaction = transaction => ({
  id: transaction.id,
  reference: transaction.reference,
  type: transaction.type,
  amount: transaction.amount,
  currency: transaction.currency,
  status: transaction.status,
  description: transaction.description,
  receiptNumber: transaction.receipt_number,
  paidAt: transaction.paid_at,
  createdAt: transaction.created_at,
  consentAt: transaction.consent_at
});

const makeTransaction = ({ userId, type, amount, currency = 'NGN', description, metadata, consentAt, status = 'pending' }) => {
  const reference = newReference();
  const result = db.prepare(`
    INSERT INTO billing_transactions
      (reference, user_id, type, amount, currency, status, description, metadata, consent_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(reference, userId, type, amount, currency, status, description, JSON.stringify(metadata), consentAt || null);
  return db.prepare('SELECT * FROM billing_transactions WHERE id = ?').get(result.lastInsertRowid);
};

const paymentDate = () => new Date().toISOString();

const applySuccessfulPayment = db.transaction((transaction, providerReference) => {
  if (transaction.status === 'paid') return false;
  if (!['pending', 'due'].includes(transaction.status)) {
    throw new Error('The billing transaction is not awaiting payment.');
  }
  const paidAt = paymentDate();
  const receiptNumber = `PG-R-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${transaction.id}`;
  if (db.prepare(`
    UPDATE billing_transactions
    SET status = 'paid', provider_reference = ?, receipt_number = ?, paid_at = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status IN ('pending', 'due')
  `).run(providerReference, receiptNumber, paidAt, transaction.id).changes !== 1) {
    throw new Error('The billing transaction changed before payment could be recorded.');
  }
  const metadata = parseMetadata(transaction);

  if (transaction.type === 'subscription') {
    const active = db.prepare(`
      SELECT ends_at FROM subscriptions
      WHERE user_id = ? AND plan_key = ? AND status = 'active' AND datetime(ends_at) > datetime(?)
      ORDER BY datetime(ends_at) DESC LIMIT 1
    `).get(transaction.user_id, metadata.planKey, paidAt);
    const startsAt = active ? active.ends_at : paidAt;
    db.prepare(`
      INSERT INTO subscriptions (user_id, plan_key, billing_period, status, starts_at, ends_at, transaction_id)
      VALUES (?, ?, ?, 'active', ?, ?, ?)
    `).run(
      transaction.user_id,
      metadata.planKey,
      metadata.period,
      startsAt,
      addBillingPeriod(startsAt, metadata.period),
      transaction.id
    );
  } else if (transaction.type === 'featured_ad') {
    const campaign = db.prepare('SELECT * FROM ad_campaigns WHERE transaction_id = ?').get(transaction.id);
    if (!campaign) throw new Error('Featured advertisement campaign was not found.');
    const startsAt = paidAt;
    const endsAt = new Date(Date.parse(startsAt) + metadata.durationDays * 86400000).toISOString();
    db.prepare(`
      UPDATE ad_campaigns SET status = 'active', starts_at = ?, ends_at = ? WHERE id = ?
    `).run(startsAt, endsAt, campaign.id);
    db.prepare('UPDATE listings SET is_featured = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(campaign.listing_id);
  } else if (transaction.type === 'promotional_campaign') {
    const campaign = db.prepare('SELECT * FROM promotional_campaigns WHERE transaction_id = ?').get(transaction.id);
    if (!campaign || campaign.status !== 'awaiting_payment') {
      throw new Error('An approved promotional campaign was not found for this payment.');
    }
    const startsAt = paidAt;
    const endsAt = new Date(Date.parse(startsAt) + metadata.durationDays * 86400000).toISOString();
    db.prepare(`
      UPDATE promotional_campaigns
      SET status = 'active', starts_at = ?, ends_at = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(startsAt, endsAt, campaign.id);
  }
  db.prepare(`
    INSERT INTO admin_audit_log (actor_id, action, details) VALUES (?, ?, ?)
  `).run(transaction.user_id, 'billing_payment_received', JSON.stringify({
    transactionId: transaction.id,
    reference: transaction.reference,
    type: transaction.type,
    amount: transaction.amount,
    currency: transaction.currency
  }));
  return true;
});

router.get('/monetization/catalog', asyncHandler(async (_req, res) => {
  const [planRows, settingRows] = await Promise.all([
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT plan_key AS key, display_name AS displayName, role, monthly_price AS monthlyPrice,
        annual_price AS annualPrice, currency, benefits, updated_at AS updatedAt
      FROM monetization_plans
      ORDER BY CASE plan_key WHEN 'free' THEN 0 ELSE 1 END, display_name
    `),
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT setting_key, setting_value FROM monetization_settings
    `)
  ]);
  const catalogPlans = planRows.map(plan => ({
    ...plan,
    monthlyPrice: Number(plan.monthlyPrice),
    annualPrice: Number(plan.annualPrice),
    benefits: JSON.parse(plan.benefits)
  }));
  const settings = Object.fromEntries(settingRows.map(({ setting_key: key, setting_value: value }) => [
    key,
    Number(value)
  ]));
  res.json({
    plans: catalogPlans,
    settings,
    payments: paymentStatus(),
    freeAccount: {
      registration: 'Free',
      benefits: plans[0].benefits
    }
  });
}));

router.get('/monetization/advertisements', asyncHandler(async (_req, res) => {
  const now = new Date().toISOString();
  const campaigns = await authDatabaseAdapter.all(sharedDatabase, `
    SELECT id, title, description, image_url AS imageUrl, destination_url AS destinationUrl, placement
    FROM promotional_campaigns
    WHERE status = 'active' AND datetime(starts_at) <= datetime(?) AND datetime(ends_at) > datetime(?)
    ORDER BY created_at DESC LIMIT 20
  `, [now, now]);
  res.json({ campaigns });
}));

router.post('/monetization/campaigns', requireAuth, (req, res) => {
  const { title, description, imageUrl, destinationUrl, placement } = req.body || {};
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  const cleanDescription = typeof description === 'string' ? description.trim() : '';
  const normalizeHttpsUrl = value => {
    if (typeof value !== 'string' || value.length > 2048) return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null;
    } catch {
      return null;
    }
  };
  const safeImageUrl = normalizeHttpsUrl(imageUrl);
  const safeDestinationUrl = normalizeHttpsUrl(destinationUrl);
  if (!cleanTitle || cleanTitle.length > 100 || !cleanDescription || cleanDescription.length > 500
    || !safeImageUrl || !safeDestinationUrl || !['home', 'properties'].includes(placement)) {
    return res.status(400).json({
      message: 'Provide a campaign title, description, HTTPS image and destination URLs, and a supported placement.'
    });
  }
  const result = db.prepare(`
    INSERT INTO promotional_campaigns (user_id, title, description, image_url, destination_url, placement)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(req.user.sub, cleanTitle, cleanDescription, safeImageUrl, safeDestinationUrl, placement);
  db.prepare('INSERT INTO admin_audit_log (actor_id, action, details) VALUES (?, ?, ?)')
    .run(req.user.sub, 'promotional_campaign_submitted', JSON.stringify({ campaignId: result.lastInsertRowid }));
  res.status(201).json({
    campaign: { id: result.lastInsertRowid, status: 'review' },
    message: 'Campaign submitted for review. Payment is requested only after administrator approval.'
  });
});

router.get('/monetization/account', requireAuth, (req, res) => {
  db.prepare(`
    UPDATE subscriptions SET status = 'expired'
    WHERE user_id = ? AND status = 'active' AND datetime(ends_at) <= CURRENT_TIMESTAMP
  `).run(req.user.sub);
  const subscriptions = db.prepare(`
    SELECT s.*, p.display_name AS plan_name, t.reference AS transaction_reference
    FROM subscriptions s
    INNER JOIN monetization_plans p ON p.plan_key = s.plan_key
    INNER JOIN billing_transactions t ON t.id = s.transaction_id
    WHERE s.user_id = ? ORDER BY s.created_at DESC
  `).all(req.user.sub);
  const transactions = db.prepare(`
    SELECT * FROM billing_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 100
  `).all(req.user.sub).map(publicTransaction);
  const chargesDue = db.prepare(`
    SELECT * FROM billing_transactions
    WHERE user_id = ? AND status = 'due' ORDER BY created_at DESC
  `).all(req.user.sub).map(publicTransaction);
  const campaigns = db.prepare(`
    SELECT id, title, placement, status, starts_at AS startsAt, ends_at AS endsAt,
      transaction_id AS transactionId, created_at AS createdAt
    FROM promotional_campaigns WHERE user_id = ? ORDER BY created_at DESC
  `).all(req.user.sub);
  res.json({
    freeAccount: true,
    subscriptions: subscriptions.map(subscription => ({
      id: subscription.id,
      planKey: subscription.plan_key,
      planName: subscription.plan_name,
      billingPeriod: subscription.billing_period,
      status: subscription.status,
      startsAt: subscription.starts_at,
      endsAt: subscription.ends_at,
      autoRenew: false,
      cancelledAt: subscription.cancelled_at,
      transactionReference: subscription.transaction_reference
    })),
    transactions,
    chargesDue,
    campaigns,
    payments: paymentStatus()
  });
});

router.post('/monetization/checkout', requireAuth, asyncHandler(async (req, res) => {
  const { consent, transactionId } = req.body || {};
  if (consent !== true) return res.status(400).json({ message: 'Explicit payment consent is required before checkout.' });
  const configuration = paymentStatus();
  if (!configuration.enabled) return res.status(503).json({ message: configuration.reason, payments: configuration });
  const consentAt = paymentDate();
  let transaction;

  if (transactionId !== undefined) {
    if (!validId(transactionId)) return res.status(400).json({ message: 'A valid invoice is required.' });
    transaction = db.prepare(`
      SELECT * FROM billing_transactions WHERE id = ? AND user_id = ? AND status = 'due'
    `).get(Number(transactionId), req.user.sub);
    if (!transaction) return res.status(404).json({ message: 'Unpaid invoice not found.' });
    db.prepare(`
      UPDATE billing_transactions SET status = 'pending', consent_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(consentAt, transaction.id);
    transaction = db.prepare('SELECT * FROM billing_transactions WHERE id = ?').get(transaction.id);
  } else {
    const { type, planKey, period, listingId, advertisementType, durationDays } = req.body || {};
    if (type === 'subscription') {
      const plan = db.prepare('SELECT * FROM monetization_plans WHERE plan_key = ? AND plan_key != ?').get(planKey, 'free');
      if (!plan || !['monthly', 'annual'].includes(period)) {
        return res.status(400).json({ message: 'Choose a supported premium plan and billing period.' });
      }
      const amount = period === 'annual' ? plan.annual_price : plan.monthly_price;
      if (!amountValue(amount)) return res.status(400).json({ message: 'This plan has no configured price yet.' });
      transaction = makeTransaction({
        userId: req.user.sub,
        type,
        amount,
        currency: plan.currency,
        description: `${plan.display_name} subscription (${period})`,
        metadata: { planKey, period },
        consentAt
      });
    } else if (type === 'featured_ad') {
      if (!validId(listingId) || !['property', 'business', 'professional_service'].includes(advertisementType)) {
        return res.status(400).json({ message: 'Choose a valid advertisement listing and category.' });
      }
      const days = Number(durationDays);
      if (!Number.isSafeInteger(days) || days < 1 || days > 90) {
        return res.status(400).json({ message: 'Advertisement duration must be from 1 to 90 days.' });
      }
      const listing = db.prepare(`
        SELECT * FROM listings WHERE id = ? AND owner_id = ? AND status = 'active' AND is_sample = 0
      `).get(Number(listingId), req.user.sub);
      if (!listing) return res.status(404).json({ message: 'Only your active, non-sample listings can be promoted.' });
      const propertyListing = ['sale', 'rent', 'lease'].includes(listing.type);
      if ((advertisementType === 'property') !== propertyListing) {
        return res.status(400).json({ message: 'The advertisement category does not match the listing.' });
      }
      const settingKey = advertisementType === 'property'
        ? 'featured_property_monthly'
        : advertisementType === 'business'
          ? 'featured_business_monthly'
          : 'featured_professional_service_monthly';
      const basePrice = allSettings()[settingKey];
      const amount = Math.ceil(basePrice * days / 30);
      if (!amountValue(amount)) return res.status(400).json({ message: 'This advertisement price has not been configured.' });
      transaction = makeTransaction({
        userId: req.user.sub,
        type,
        amount,
        description: `Featured ${advertisementType.replaceAll('_', ' ')} advertisement · ${listing.title} · ${days} days`,
        metadata: { listingId: listing.id, advertisementType, durationDays: days },
        consentAt
      });
      db.prepare(`
        INSERT INTO ad_campaigns (user_id, listing_id, advertisement_type, transaction_id)
        VALUES (?, ?, ?, ?)
      `).run(req.user.sub, listing.id, advertisementType, transaction.id);
    } else {
      return res.status(400).json({ message: 'Choose a supported subscription, advertisement, or invoice checkout.' });
    }
  }

  try {
    const user = db.prepare('SELECT id, email FROM users WHERE id = ?').get(req.user.sub);
    const checkout = await initializeCheckout(transaction, user);
    db.prepare(`
      UPDATE billing_transactions SET provider = ?, provider_reference = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(configuration.provider, checkout.providerReference, transaction.id);
    res.status(201).json({
      transaction: publicTransaction(db.prepare('SELECT * FROM billing_transactions WHERE id = ?').get(transaction.id)),
      checkoutUrl: checkout.url,
      message: 'Checkout was prepared. Your account is updated only after the provider confirms payment.'
    });
  } catch (error) {
    db.prepare(`
      UPDATE billing_transactions SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(transaction.id);
    console.error('Payment checkout initialization failed.', error);
    res.status(502).json({ message: error.message || 'The payment provider could not start checkout.' });
  }
}));

router.post('/monetization/subscriptions/:id/cancel', requireAuth, (req, res) => {
  const subscriptionId = Number(req.params.id);
  if (!validId(subscriptionId)) return res.status(400).json({ message: 'A valid subscription is required.' });
  const subscription = db.prepare(`
    SELECT id, status, cancelled_at, ends_at FROM subscriptions WHERE id = ? AND user_id = ?
  `).get(subscriptionId, req.user.sub);
  if (!subscription) return res.status(404).json({ message: 'Subscription not found.' });
  if (subscription.status !== 'active') return res.status(400).json({ message: 'Only active subscriptions can be cancelled.' });
  db.prepare(`
    UPDATE subscriptions SET cancelled_at = COALESCE(cancelled_at, ?), auto_renew = 0 WHERE id = ?
  `).run(paymentDate(), subscriptionId);
  res.json({
    message: 'Renewal is off. No future payment will be taken; current access remains until the listed expiry date.',
    endsAt: subscription.ends_at
  });
});

router.get('/monetization/transactions/:id/receipt', requireAuth, asyncHandler(async (req, res) => {
  const transactionId = Number(req.params.id);
  if (!validId(transactionId)) return res.status(400).json({ message: 'A valid transaction is required.' });
  const transaction = await authDatabaseAdapter.get(sharedDatabase, `
    SELECT t.*, u.name AS customer_name, u.email AS customer_email
    FROM billing_transactions t INNER JOIN users u ON u.id = t.user_id
    WHERE t.id = ? AND (t.user_id = ? OR ? = 1)
  `, [transactionId, req.user.sub, req.user.isAdmin ? 1 : 0]);
  if (!transaction) return res.status(404).json({ message: 'Transaction not found.' });
  if (transaction.status !== 'paid' || !transaction.receipt_number) {
    return res.status(409).json({ message: 'A receipt is available only after the provider confirms successful payment.' });
  }
  res.json({
    receipt: {
      receiptNumber: transaction.receipt_number,
      reference: transaction.reference,
      customerName: transaction.customer_name,
      customerEmail: transaction.customer_email,
      description: transaction.description,
      amount: Number(transaction.amount),
      currency: transaction.currency,
      paidAt: transaction.paid_at,
      provider: transaction.provider
    }
  });
}));

router.post('/monetization/webhooks/:provider', (req, res) => {
  const { provider } = req.params;
  const payments = paymentConfiguration();
  if (!payments.enabled) {
    return res.status(503).json({ message: 'Payments are disabled for this environment.' });
  }
  if (!['paystack', 'stripe'].includes(provider) || provider !== payments.provider) {
    return res.status(404).json({ message: 'Payment provider webhook is not configured.' });
  }
  let event;
  try {
    const signature = provider === 'paystack'
      ? req.get('x-paystack-signature')
      : req.get('stripe-signature');
    event = verifyWebhook(provider, req.rawBody, signature);
  } catch (error) {
    console.warn('Rejected payment provider webhook.', error.message);
    return res.status(400).json({ message: error.message });
  }
  if (!event) return res.json({ received: true, ignored: true });
  if (!event.successful) return res.json({ received: true, ignored: true });
  if (!event.reference || !amountValue(event.amount) || !event.currency) {
    return res.status(400).json({ message: 'Verified payment event is missing transaction details.' });
  }
  const transaction = db.prepare('SELECT * FROM billing_transactions WHERE reference = ?').get(event.reference);
  if (!transaction || transaction.provider !== provider) {
    return res.status(404).json({ message: 'Matching billing transaction not found.' });
  }
  if (Number(transaction.amount) !== Number(event.amount) || transaction.currency !== event.currency) {
    return res.status(400).json({ message: 'Verified payment amount or currency does not match the invoice.' });
  }
  try {
    applySuccessfulPayment(transaction, event.providerReference || event.reference);
    res.json({ received: true });
  } catch (error) {
    console.error('Could not record verified payment.', error);
    res.status(500).json({ message: 'Verified payment could not be recorded. Retry the webhook delivery.' });
  }
});

router.get('/admin/monetization', requireAuth, requireAdmin, asyncHandler(async (_req, res) => {
  const [
    planRows,
    settingRows,
    subscriptions,
    advertisements,
    promotionalCampaigns,
    serviceBookings,
    transactions,
    revenue,
    revenueByType
  ] = await Promise.all([
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT plan_key AS key, display_name AS displayName, role, monthly_price AS monthlyPrice,
        annual_price AS annualPrice, currency, benefits, updated_at AS updatedAt
      FROM monetization_plans
      ORDER BY CASE plan_key WHEN 'free' THEN 0 ELSE 1 END, display_name
    `),
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT setting_key, setting_value FROM monetization_settings
    `),
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT s.*, p.display_name AS plan_name, u.name AS user_name, u.email AS user_email,
        t.reference AS transaction_reference
      FROM subscriptions s
      JOIN monetization_plans p ON p.plan_key = s.plan_key
      JOIN users u ON u.id = s.user_id
      JOIN billing_transactions t ON t.id = s.transaction_id
      ORDER BY s.created_at DESC LIMIT 500
    `),
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT a.*, l.title AS listing_title, u.name AS user_name, u.email AS user_email,
        t.amount, t.currency, t.status AS payment_status, t.reference
      FROM ad_campaigns a
      JOIN listings l ON l.id = a.listing_id
      JOIN users u ON u.id = a.user_id
      JOIN billing_transactions t ON t.id = a.transaction_id
      ORDER BY a.created_at DESC LIMIT 500
    `),
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT c.*, u.name AS user_name, u.email AS user_email,
        t.amount, t.currency, t.status AS payment_status, t.reference
      FROM promotional_campaigns c
      JOIN users u ON u.id = c.user_id
      LEFT JOIN billing_transactions t ON t.id = c.transaction_id
      ORDER BY c.created_at DESC LIMIT 500
    `),
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT r.id, r.completed_at, r.requester_id, l.title AS service_title,
        l.owner_id AS provider_id, provider.name AS provider_name, provider.email AS provider_email,
        requester.name AS requester_name
      FROM cleaning_service_requests r
      JOIN listings l ON l.id = r.listing_id
      JOIN users provider ON provider.id = l.owner_id
      JOIN users requester ON requester.id = r.requester_id
      WHERE r.status = 'completed' AND r.completed_at IS NOT NULL
      ORDER BY r.completed_at DESC LIMIT 500
    `),
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT t.*, u.name AS user_name, u.email AS user_email
      FROM billing_transactions t JOIN users u ON u.id = t.user_id
      ORDER BY t.created_at DESC LIMIT 500
    `),
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT currency, SUM(amount) AS gross, COUNT(*) AS transactions
      FROM billing_transactions WHERE status = 'paid' GROUP BY currency
    `),
    authDatabaseAdapter.all(sharedDatabase, `
      SELECT type, currency, SUM(amount) AS gross, COUNT(*) AS transactions
      FROM billing_transactions WHERE status = 'paid'
      GROUP BY type, currency ORDER BY currency, type
    `)
  ]);
  const catalogPlans = planRows.map(plan => ({
    ...plan,
    monthlyPrice: Number(plan.monthlyPrice),
    annualPrice: Number(plan.annualPrice),
    benefits: JSON.parse(plan.benefits)
  }));
  const settings = Object.fromEntries(settingRows.map(({ setting_key: key, setting_value: value }) => [
    key,
    Number(value)
  ]));
  res.json({
    plans: catalogPlans,
    settings,
    payments: paymentStatus(),
    subscriptions,
    advertisements,
    promotionalCampaigns,
    serviceBookings,
    transactions: transactions.map(publicTransaction).map((transaction, index) => ({
      ...transaction,
      userName: transactions[index].user_name,
      userEmail: transactions[index].user_email
    })),
    revenue,
    revenueByType
  });
}));

router.put('/admin/monetization/config', requireAuth, requireAdmin, (req, res) => {
  const { plans: planUpdates, settings } = req.body || {};
  if (!planUpdates || typeof planUpdates !== 'object' || Array.isArray(planUpdates)
    || !settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return res.status(400).json({ message: 'Plan prices and fee settings are required.' });
  }
  const validCurrencies = new Set(['NGN', 'USD', 'GBP', 'EUR']);
  const updatePlan = db.prepare(`
    UPDATE monetization_plans
    SET monthly_price = ?, annual_price = ?, currency = ?, updated_at = CURRENT_TIMESTAMP
    WHERE plan_key = ? AND plan_key != 'free'
  `);
  for (const [key, value] of Object.entries(planUpdates)) {
    if (!plans.some(plan => plan.key === key && key !== 'free')
      || !Number.isSafeInteger(Number(value.monthlyPrice)) || Number(value.monthlyPrice) < 0
      || !Number.isSafeInteger(Number(value.annualPrice)) || Number(value.annualPrice) < 0
      || !validCurrencies.has(value.currency)) {
      return res.status(400).json({ message: `Invalid pricing values for plan ${key}.` });
    }
  }
  const updateSetting = db.prepare(`
    INSERT INTO monetization_settings (setting_key, setting_value, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = CURRENT_TIMESTAMP
  `);
  for (const [key, value] of Object.entries(settings)) {
    if (!Object.hasOwn(settingLabels, key) || !Number.isFinite(Number(value)) || Number(value) < 0
      || (key.includes('percent') && Number(value) > 100)) {
      return res.status(400).json({ message: `Invalid fee or advertisement price for ${key}.` });
    }
  }
  db.transaction(() => {
    for (const [key, value] of Object.entries(planUpdates)) {
      updatePlan.run(Number(value.monthlyPrice), Number(value.annualPrice), value.currency, key);
    }
    for (const [key, value] of Object.entries(settings)) updateSetting.run(key, String(value));
  })();
  db.prepare('INSERT INTO admin_audit_log (actor_id, action, details) VALUES (?, ?, ?)')
    .run(req.user.sub, 'monetization_configuration_updated', JSON.stringify({ planKeys: Object.keys(planUpdates), settings: Object.keys(settings) }));
  res.json({ plans: allPlans(), settings: allSettings(), message: 'Monetization configuration saved.' });
});

router.post('/admin/monetization/charges', requireAuth, requireAdmin, (req, res) => {
  const { type, userId, transactionType, principalAmount, opportunityId, serviceRequestId, description } = req.body || {};
  if (!['commission', 'service_booking_commission', 'investment_admin_fee'].includes(type) || !validId(userId)
    || !amountValue(principalAmount) || typeof description !== 'string' || description.trim().length < 4
    || description.trim().length > 240) {
    return res.status(400).json({ message: 'Choose a valid charge type, account, amount, and description.' });
  }
  const user = db.prepare('SELECT id FROM users WHERE id = ?').get(Number(userId));
  if (!user) return res.status(404).json({ message: 'Charge account not found.' });
  const currentSettings = allSettings();
  let rate;
  let metadata;

  if (type === 'commission') {
    if (!['sale', 'purchase', 'rent', 'lease'].includes(transactionType)) {
      return res.status(400).json({ message: 'Choose a property sale, purchase, rental, or lease transaction.' });
    }
    rate = currentSettings[`commission_${transactionType}_percent`];
    if (!rate) return res.status(400).json({ message: 'The commission rate must be configured before creating an invoice.' });
    metadata = { transactionType, principalAmount: Number(principalAmount), rate };
  } else if (type === 'service_booking_commission') {
    if (!validId(serviceRequestId)) {
      return res.status(400).json({ message: 'A completed service booking is required.' });
    }
    const request = db.prepare(`
      SELECT r.id, r.status, r.completed_at, l.owner_id
      FROM cleaning_service_requests r JOIN listings l ON l.id = r.listing_id
      WHERE r.id = ?
    `).get(Number(serviceRequestId));
    if (!request || request.status !== 'completed' || !request.completed_at
      || Number(request.owner_id) !== Number(userId)) {
      return res.status(400).json({ message: 'Only a completed service booking for the invoiced provider can be charged.' });
    }
    rate = currentSettings.service_booking_percent;
    if (!rate) return res.status(400).json({ message: 'The service booking commission rate must be configured before creating an invoice.' });
    metadata = { serviceRequestId: Number(serviceRequestId), principalAmount: Number(principalAmount), rate };
  } else {
    if (process.env.INVESTMENT_FEES_COMPLIANCE_APPROVED !== 'true') {
      return res.status(403).json({ message: 'Investment administration charges require documented legal/compliance approval and INVESTMENT_FEES_COMPLIANCE_APPROVED=true.' });
    }
    if (!validId(opportunityId)) return res.status(400).json({ message: 'A reviewed property investment opportunity is required.' });
    const opportunity = db.prepare(`
      SELECT id, owner_id, status FROM investment_opportunities WHERE id = ?
    `).get(Number(opportunityId));
    if (!opportunity || opportunity.status !== 'active' || opportunity.owner_id !== Number(userId)) {
      return res.status(400).json({ message: 'The approved opportunity must belong to the invoiced account.' });
    }
    rate = currentSettings.investment_admin_percent;
    if (!rate) return res.status(400).json({ message: 'The investment administration fee must be configured before creating an invoice.' });
    metadata = {
      opportunityId: Number(opportunityId),
      principalAmount: Number(principalAmount),
      rate,
      complianceApprovedAtCreation: true
    };
  }

  const amount = Math.ceil(Number(principalAmount) * rate / 100);
  if (!amountValue(amount)) return res.status(400).json({ message: 'The configured rate results in an invalid fee amount.' });
  const transaction = makeTransaction({
    userId: Number(userId),
    type,
    amount,
    currency: 'NGN',
    description: description.trim(),
    metadata,
    status: 'due'
  });
  db.prepare('INSERT INTO admin_audit_log (actor_id, action, details) VALUES (?, ?, ?)')
    .run(req.user.sub, 'monetization_charge_created', JSON.stringify({
      transactionId: transaction.id,
      type,
      userId: Number(userId),
      amount,
      currency: 'NGN'
    }));
  res.status(201).json({ transaction: publicTransaction(transaction), message: 'Invoice created. The account holder must explicitly consent before checkout.' });
});

router.post('/admin/monetization/campaigns/:id/review', requireAuth, requireAdmin, (req, res) => {
  const campaignId = Number(req.params.id);
  const { decision } = req.body || {};
  if (!validId(campaignId) || !['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ message: 'Choose a valid campaign and review decision.' });
  }
  const campaign = db.prepare('SELECT * FROM promotional_campaigns WHERE id = ?').get(campaignId);
  if (!campaign) return res.status(404).json({ message: 'Promotional campaign not found.' });
  if (campaign.status !== 'review') return res.status(409).json({ message: 'This campaign has already been reviewed.' });

  if (decision === 'rejected') {
    db.prepare(`
      UPDATE promotional_campaigns SET status = 'rejected', updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(campaignId);
  } else {
    const amount = allSettings().promotional_campaign_monthly;
    if (!amountValue(amount)) {
      return res.status(400).json({ message: 'Configure a promotional campaign price before approving campaigns.' });
    }
    const transaction = makeTransaction({
      userId: campaign.user_id,
      type: 'promotional_campaign',
      amount,
      currency: 'NGN',
      description: `Promotional campaign · ${campaign.title} · 30 days`,
      metadata: { campaignId, durationDays: 30 },
      status: 'due'
    });
    db.prepare(`
      UPDATE promotional_campaigns
      SET status = 'awaiting_payment', transaction_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(transaction.id, campaignId);
  }
  db.prepare('INSERT INTO admin_audit_log (actor_id, action, details) VALUES (?, ?, ?)')
    .run(req.user.sub, 'promotional_campaign_reviewed', JSON.stringify({ campaignId, decision }));
  res.json({
    message: decision === 'approved'
      ? 'Campaign approved. The advertiser can review and pay the 30-day invoice from their account.'
      : 'Campaign rejected. No payment was requested.'
  });
});

router.post('/admin/monetization/campaigns/:id/cancel', requireAuth, requireAdmin, (req, res) => {
  const campaignId = Number(req.params.id);
  if (!validId(campaignId)) return res.status(400).json({ message: 'A valid campaign is required.' });
  const campaign = db.prepare('SELECT * FROM promotional_campaigns WHERE id = ?').get(campaignId);
  if (!campaign) return res.status(404).json({ message: 'Promotional campaign not found.' });
  if (!['awaiting_payment', 'active'].includes(campaign.status)) {
    return res.status(409).json({ message: 'Only unpaid or active campaigns can be cancelled.' });
  }
  const cancelCampaign = db.transaction(() => {
    db.prepare(`
      UPDATE promotional_campaigns SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(campaignId);
    if (campaign.transaction_id) {
      db.prepare(`
        UPDATE billing_transactions SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'due'
      `).run(campaign.transaction_id);
    }
    db.prepare('INSERT INTO admin_audit_log (actor_id, action, details) VALUES (?, ?, ?)')
      .run(req.user.sub, 'promotional_campaign_cancelled', JSON.stringify({ campaignId }));
  });
  cancelCampaign();
  res.json({ message: 'Campaign cancelled. This does not automatically refund a provider payment.' });
});

router.post('/admin/monetization/advertisements/:id/cancel', requireAuth, requireAdmin, (req, res) => {
  const campaignId = Number(req.params.id);
  if (!validId(campaignId)) return res.status(400).json({ message: 'A valid advertisement is required.' });
  const campaign = db.prepare('SELECT * FROM ad_campaigns WHERE id = ?').get(campaignId);
  if (!campaign) return res.status(404).json({ message: 'Advertisement not found.' });
  db.prepare('UPDATE ad_campaigns SET status = ? WHERE id = ?').run('cancelled', campaignId);
  db.prepare(`
    UPDATE listings SET is_featured = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?
      AND NOT EXISTS (SELECT 1 FROM ad_campaigns WHERE listing_id = ? AND status = 'active' AND datetime(ends_at) > CURRENT_TIMESTAMP)
  `).run(campaign.listing_id, campaign.listing_id);
  db.prepare('INSERT INTO admin_audit_log (actor_id, action, details) VALUES (?, ?, ?)')
    .run(req.user.sub, 'featured_ad_cancelled', JSON.stringify({ campaignId }));
  res.json({ message: 'Advertisement campaign cancelled. This does not automatically refund a provider payment.' });
});

router.post('/admin/monetization/subscriptions/:id/cancel', requireAuth, requireAdmin, (req, res) => {
  const subscriptionId = Number(req.params.id);
  if (!validId(subscriptionId)) return res.status(400).json({ message: 'A valid subscription is required.' });
  const subscription = db.prepare(`
    SELECT id, status, ends_at FROM subscriptions WHERE id = ?
  `).get(subscriptionId);
  if (!subscription) return res.status(404).json({ message: 'Subscription not found.' });
  if (subscription.status !== 'active') return res.status(400).json({ message: 'Only active subscriptions can be ended.' });
  db.prepare(`
    UPDATE subscriptions SET status = 'cancelled', cancelled_at = ?, auto_renew = 0 WHERE id = ?
  `).run(paymentDate(), subscriptionId);
  db.prepare('INSERT INTO admin_audit_log (actor_id, action, details) VALUES (?, ?, ?)')
    .run(req.user.sub, 'subscription_ended_by_admin', JSON.stringify({ subscriptionId }));
  res.json({ message: 'Subscription marked cancelled. No future payment will be taken.', endsAt: subscription.ends_at });
});

module.exports = router;
