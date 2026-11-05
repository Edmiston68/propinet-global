const crypto = require('node:crypto');
const express = require('express');
const db = require('./db');
const { requireAuth, requireAdmin } = require('./auth');
const { initializeCheckout, paymentConfiguration, verifyWebhook } = require('./payments');

const router = express.Router();
const plans = [
  ['free', 'Free', 'all', ['Free registration and basic account', 'Browse and search properties and services', 'Submit listings, enquiries and investment interests']],
  ['agent', 'Property Agent', 'agent', ['Premium badge on professional listings', 'Manage listings, enquiries and billing in one account', 'Optional paid listing promotion']],
  ['builder', 'Builder', 'builder', ['Premium badge on professional listings', 'Manage service listings and enquiries in one account', 'Optional paid service promotion']],
  ['engineer', 'Engineer', 'engineer', ['Premium badge on professional listings', 'Manage service listings and enquiries in one account', 'Optional paid service promotion']],
  ['cleaner', 'Cleaning Professional', 'cleaner', ['Premium badge on professional listings', 'Manage cleaning listings and service requests', 'Optional paid service promotion']],
  ['mechanic', 'Mechanic / Technician', 'mechanic', ['Premium badge on professional listings', 'Manage service listings and enquiries in one account', 'Optional paid service promotion']],
  ['technician', 'Technician', 'technician', ['Premium badge on professional listings', 'Manage service listings and enquiries in one account', 'Optional paid service promotion']],
  ['premium_investor', 'Premium Investor', 'investor', ['Premium investor account status and billing management', 'Use existing investor alerts and group features', 'All opportunities remain subject to review and risk disclosure']]
].map(([key, displayName, role, benefitList]) => ({
  key,
  displayName,
  role,
  monthlyPrice: 0,
  annualPrice: 0,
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
  investment_admin_percent: 'Investment administration fee (%)'
};

const insertPlan = db.prepare(`
  INSERT OR IGNORE INTO monetization_plans
    (plan_key, display_name, role, monthly_price, annual_price, currency, benefits)
  VALUES (?, ?, ?, 0, 0, 'NGN', ?)
`);
for (const plan of plans) insertPlan.run(plan.key, plan.displayName, plan.role, JSON.stringify(plan.benefits));
const insertSetting = db.prepare(`
  INSERT OR IGNORE INTO monetization_settings (setting_key, setting_value) VALUES (?, ?)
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
const addPeriod = (date, period) => {
  const result = new Date(date);
  if (period === 'annual') result.setUTCFullYear(result.getUTCFullYear() + 1);
  else result.setUTCMonth(result.getUTCMonth() + 1);
  return result.toISOString();
};

const applySuccessfulPayment = db.transaction((transaction, providerReference) => {
  if (transaction.status === 'paid') return false;
  const paidAt = paymentDate();
  const receiptNumber = `PG-R-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${transaction.id}`;
  db.prepare(`
    UPDATE billing_transactions
    SET status = 'paid', provider_reference = ?, receipt_number = ?, paid_at = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status IN ('pending', 'due')
  `).run(providerReference, receiptNumber, paidAt, transaction.id);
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
      addPeriod(startsAt, metadata.period),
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

router.get('/monetization/catalog', (_req, res) => {
  res.json({
    plans: allPlans(),
    settings: allSettings(),
    payments: paymentStatus(),
    freeAccount: {
      registration: 'Free',
      benefits: plans[0].benefits
    }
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
    payments: paymentStatus()
  });
});

router.post('/monetization/checkout', requireAuth, async (req, res) => {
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
});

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

router.get('/monetization/transactions/:id/receipt', requireAuth, (req, res) => {
  const transactionId = Number(req.params.id);
  if (!validId(transactionId)) return res.status(400).json({ message: 'A valid transaction is required.' });
  const transaction = db.prepare(`
    SELECT t.*, u.name AS customer_name, u.email AS customer_email
    FROM billing_transactions t INNER JOIN users u ON u.id = t.user_id
    WHERE t.id = ? AND (t.user_id = ? OR ? = 1)
  `).get(transactionId, req.user.sub, req.user.isAdmin ? 1 : 0);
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
      amount: transaction.amount,
      currency: transaction.currency,
      paidAt: transaction.paid_at,
      provider: transaction.provider
    }
  });
});

router.post('/monetization/webhooks/:provider', (req, res) => {
  const { provider } = req.params;
  if (!['paystack', 'stripe'].includes(provider) || provider !== paymentConfiguration().provider) {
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

router.get('/admin/monetization', requireAuth, requireAdmin, (_req, res) => {
  const subscriptions = db.prepare(`
    SELECT s.*, p.display_name AS plan_name, u.name AS user_name, u.email AS user_email,
      t.reference AS transaction_reference
    FROM subscriptions s
    JOIN monetization_plans p ON p.plan_key = s.plan_key
    JOIN users u ON u.id = s.user_id
    JOIN billing_transactions t ON t.id = s.transaction_id
    ORDER BY s.created_at DESC LIMIT 500
  `).all();
  const advertisements = db.prepare(`
    SELECT a.*, l.title AS listing_title, u.name AS user_name, u.email AS user_email,
      t.amount, t.currency, t.status AS payment_status, t.reference
    FROM ad_campaigns a
    JOIN listings l ON l.id = a.listing_id
    JOIN users u ON u.id = a.user_id
    JOIN billing_transactions t ON t.id = a.transaction_id
    ORDER BY a.created_at DESC LIMIT 500
  `).all();
  const transactions = db.prepare(`
    SELECT t.*, u.name AS user_name, u.email AS user_email
    FROM billing_transactions t JOIN users u ON u.id = t.user_id
    ORDER BY t.created_at DESC LIMIT 500
  `).all();
  res.json({
    plans: allPlans(),
    settings: allSettings(),
    payments: paymentStatus(),
    subscriptions,
    advertisements,
    transactions: transactions.map(publicTransaction).map((transaction, index) => ({
      ...transaction,
      userName: transactions[index].user_name,
      userEmail: transactions[index].user_email
    })),
    revenue: db.prepare(`
      SELECT currency, SUM(amount) AS gross, COUNT(*) AS transactions
      FROM billing_transactions WHERE status = 'paid' GROUP BY currency
    `).all()
  });
});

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
  const { type, userId, transactionType, principalAmount, opportunityId, description } = req.body || {};
  if (!['commission', 'investment_admin_fee'].includes(type) || !validId(userId)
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
