const express = require('express');
const db = require('./db');
const { requireAuth, requireAdmin } = require('./auth');
const {
  notificationSummary,
  sendAdminEmailNotification,
  sendUserEmailNotification
} = require('./notifications');
const { convertEstimate, countryCurrency, isWithinAmountRange } = require('../currency-data');
const asyncHandler = require('./async-handler');
const authDatabaseAdapter = require('./auth-database');

const router = express.Router();
let sharedDatabase = db;
router.setSharedDatabase = (database) => {
  sharedDatabase = database;
};
const investmentTypes = new Set(['equity', 'rental-income', 'development', 'land', 'other']);
const investorAlertTypes = new Set([...investmentTypes, 'property']);
const cleanString = (value, maxLength) => (
  typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
);
const parseOptionalAmount = (value) => {
  if (value === '' || value == null) return null;
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : NaN;
};
const isMember = (groupId, userId) => Boolean(db.prepare(
  'SELECT 1 FROM investor_group_members WHERE group_id = ? AND user_id = ?'
).get(groupId, userId));
const FX_CACHE_MAX_AGE = 12 * 60 * 60 * 1000;
const FX_CACHE_MAX_STALE = 7 * 24 * 60 * 60 * 1000;
const ngnRateCache = new Map();

const getNgnRate = async (currency) => {
  if (currency === 'NGN') return 1;
  const cached = ngnRateCache.get(currency);
  if (cached && Date.now() - cached.fetchedAt < FX_CACHE_MAX_AGE) return cached.rate;

  try {
    const response = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(currency)}`, {
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(`Exchange-rate service returned ${response.status}.`);
    const payload = await response.json();
    const rate = Number(payload.rates?.NGN);
    if (payload.result !== 'success' || !Number.isFinite(rate) || rate <= 0) {
      throw new Error('Exchange-rate service returned no usable NGN rate.');
    }
    ngnRateCache.set(currency, { rate, fetchedAt: Date.now() });
    return rate;
  } catch (error) {
    if (cached && Date.now() - cached.fetchedAt <= FX_CACHE_MAX_STALE) {
      console.warn(`Using a cached ${currency}/NGN estimate for investor alert matching.`);
      return cached.rate;
    }
    console.error(`Could not load a ${currency}/NGN rate for investor alerts.`, error.message);
    return null;
  }
};

const safeOpportunity = (row) => ({
  id: row.id,
  title: row.title,
  description: row.description,
  location: row.location,
  investmentType: row.investment_type,
  minimumInvestment: row.minimum_investment,
  targetAmount: row.target_amount,
  expectedReturn: row.expected_return,
  riskDisclosure: row.risk_disclosure,
  sourceName: row.source_name,
  sourceUrl: row.source_url,
  sourceVerified: Boolean(row.source_verified),
  external: Boolean(row.is_external),
  status: row.status,
  createdAt: row.created_at
});

const safeInvestmentOrder = (row) => ({
  id: row.id,
  opportunityId: row.opportunity_id,
  opportunityTitle: row.opportunity_title,
  userId: row.user_id,
  userName: row.user_name,
  userEmail: row.user_email,
  amount: row.amount,
  message: row.message,
  status: row.status,
  reviewedAt: row.reviewed_at,
  createdAt: row.created_at
});

const sendOpportunityAlerts = async (opportunity) => {
  const subscribers = db.prepare(`
    SELECT u.email, p.locations, p.investment_types, p.minimum_investment, p.maximum_investment
    FROM investor_alert_preferences p
    INNER JOIN users u ON u.id = p.user_id
    WHERE p.email_enabled = 1
  `).all();
  const matching = subscribers.filter((subscriber) => {
    const locations = subscriber.locations.split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
    const types = subscriber.investment_types.split(',').map((value) => value.trim()).filter(Boolean);
    return (!locations.length || locations.some((location) => opportunity.location.toLowerCase().includes(location)))
      && (!types.length || types.includes(opportunity.investmentType))
      && (subscriber.minimum_investment == null || opportunity.minimumInvestment >= subscriber.minimum_investment)
      && (subscriber.maximum_investment == null || opportunity.minimumInvestment <= subscriber.maximum_investment);
  });
  const notifications = await Promise.all(matching.map((subscriber) => sendUserEmailNotification({
    email: subscriber.email,
    subject: `New reviewed property investment opportunity: ${opportunity.title}`,
    text: [
      `A reviewed property investment opportunity matching your alerts is available: ${opportunity.title}.`,
      '',
      `Location: ${opportunity.location}`,
      `Minimum investment: ${opportunity.minimumInvestment.toLocaleString('en-NG')} NGN`,
      `Source: ${opportunity.sourceName || 'PROPINET GLOBAL'}`,
      opportunity.sourceUrl ? `Source details: ${opportunity.sourceUrl}` : '',
      '',
      'This notice is informational only. Review all documents, risks, fees, and legal terms independently. No investment or payment is made through this email.'
    ].filter(Boolean).join('\n')
  })));
  return { matchedInvestors: matching.length, notifications };
};

const sendPropertyAlerts = async (listing) => {
  const subscribers = db.prepare(`
    SELECT u.email, p.locations, p.minimum_investment, p.maximum_investment
    FROM investor_alert_preferences p
    INNER JOIN users u ON u.id = p.user_id
    WHERE p.email_enabled = 1 AND (',' || p.investment_types || ',') LIKE '%,property,%'
  `).all();
  const currency = String(listing.currency || countryCurrency(listing.country_code) || 'NGN').toUpperCase();
  const needsConversion = currency !== 'NGN'
    && subscribers.some((subscriber) => subscriber.minimum_investment != null || subscriber.maximum_investment != null);
  const rate = needsConversion ? await getNgnRate(currency) : null;
  const ratesByBase = rate ? { [currency]: { rates: { NGN: rate } } } : {};
  const ngnAmount = needsConversion && rate
    ? convertEstimate(listing.price, currency, 'NGN', ratesByBase)?.amount
    : currency === 'NGN' ? listing.price : null;
  const matching = subscribers.filter((subscriber) => {
    const locations = subscriber.locations.split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
    const hasAmountFilters = subscriber.minimum_investment != null || subscriber.maximum_investment != null;
    return (!locations.length || locations.some((location) => listing.location.toLowerCase().includes(location)))
      && isWithinAmountRange(
        listing.price,
        currency,
        'NGN',
        ratesByBase,
        subscriber.minimum_investment,
        subscriber.maximum_investment
      )
      && (!hasAmountFilters || ngnAmount != null);
  });
  const notifications = await Promise.all(matching.map((subscriber) => sendUserEmailNotification({
    email: subscriber.email,
    subject: `New reviewed property listing: ${listing.title}`,
    text: [
      `A reviewed external property listing matching your alerts is available: ${listing.title}.`,
      '',
      `Type: ${listing.type}`,
      `Location: ${listing.location}`,
      `Price: ${listing.price.toLocaleString('en-US')} ${currency}`,
      ...(currency !== 'NGN' && ngnAmount != null
        ? [`Approximate alert-comparison value: ${Math.round(ngnAmount).toLocaleString('en-NG')} NGN using a daily reference rate.`]
        : []),
      `Source: ${listing.source_name}`,
      `Source details: ${listing.source_url}`,
      '',
      'Verify ownership, current availability, fees, and legal documents directly with the source. This is not a property transaction, offer to invest, or payment.'
    ].join('\n')
  })));
  return { matchedInvestors: matching.length, notifications };
};

router.get('/investment-opportunities', asyncHandler(async (_req, res) => {
  const rows = await authDatabaseAdapter.all(sharedDatabase, `
    SELECT * FROM investment_opportunities
    WHERE status = 'active' AND (is_external = 0 OR source_verified = 1)
    ORDER BY created_at DESC
  `);
  res.json({ opportunities: rows.map(safeOpportunity) });
}));

router.post('/investment-opportunities', requireAuth, (req, res) => {
  const { title, description, location, investmentType, minimumInvestment, targetAmount, expectedReturn, riskDisclosure } = req.body || {};
  const minimum = parseOptionalAmount(minimumInvestment);
  const target = parseOptionalAmount(targetAmount);
  if (
    !cleanString(title, 120) ||
    !cleanString(description, 3000) ||
    !cleanString(location, 160) ||
    !investmentTypes.has(investmentType) ||
    !Number.isSafeInteger(minimum) ||
    minimum < 1 ||
    Number.isNaN(target) ||
    (target != null && target < minimum) ||
    !cleanString(riskDisclosure, 2000)
  ) {
    return res.status(400).json({ message: 'Provide a title, description, location, supported investment type, valid amounts, and risk disclosure.' });
  }
  const result = db.prepare(`
    INSERT INTO investment_opportunities (
      title, description, location, investment_type, minimum_investment,
      target_amount, expected_return, risk_disclosure, owner_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    cleanString(title, 120),
    cleanString(description, 3000),
    cleanString(location, 160),
    investmentType,
    minimum,
    target,
    cleanString(expectedReturn, 160),
    cleanString(riskDisclosure, 2000),
    req.user.sub
  );
  res.status(201).json({
    opportunity: safeOpportunity(db.prepare('SELECT * FROM investment_opportunities WHERE id = ?').get(result.lastInsertRowid)),
    message: 'Opportunity submitted for review. It is not published or accepting funds yet.'
  });
});

router.post('/investment-opportunities/:id/interest', requireAuth, (req, res) => {
  const opportunityId = Number(req.params.id);
  const opportunity = db.prepare(`
    SELECT id FROM investment_opportunities
    WHERE id = ? AND status = 'active' AND (is_external = 0 OR source_verified = 1)
  `).get(opportunityId);
  if (!opportunity) return res.status(404).json({ message: 'Verified opportunity not found.' });
  try {
    db.prepare(`
      INSERT INTO investment_interests (opportunity_id, user_id, message)
      VALUES (?, ?, ?)
    `).run(opportunityId, req.user.sub, cleanString(req.body?.message, 1000));
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ message: 'You have already registered interest in this opportunity.' });
    }
    throw error;
  }
  res.status(201).json({
    message: 'Your interest was recorded. No funds, investment, or payment were made.'
  });
});

router.post('/investment-opportunities/:id/orders', requireAuth, asyncHandler(async (req, res) => {
  const opportunityId = Number(req.params.id);
  const amount = Number(req.body?.amount);
  const message = cleanString(req.body?.message, 1000);
  if (!Number.isSafeInteger(opportunityId) || opportunityId < 1) {
    return res.status(400).json({ message: 'A valid investment opportunity is required.' });
  }
  if (!Number.isSafeInteger(amount) || amount < 1) {
    return res.status(400).json({ message: 'Enter a whole-number amount greater than zero.' });
  }

  const submitOrder = db.transaction(() => {
    const opportunity = db.prepare(`
      SELECT id, title, minimum_investment, target_amount
      FROM investment_opportunities
      WHERE id = ? AND status = 'active' AND (is_external = 0 OR source_verified = 1)
    `).get(opportunityId);
    if (!opportunity) return { error: 'not_found' };
    if (amount < opportunity.minimum_investment) return { error: 'below_minimum' };

    if (opportunity.target_amount != null) {
      const reserved = db.prepare(`
        SELECT COALESCE(SUM(amount), 0) AS total
        FROM investment_orders
        WHERE opportunity_id = ? AND status IN ('submitted', 'approved')
      `).get(opportunityId).total;
      if (amount > opportunity.target_amount - reserved) return { error: 'target_reached' };
    }

    const result = db.prepare(`
      INSERT INTO investment_orders (opportunity_id, user_id, amount, message)
      VALUES (?, ?, ?, ?)
    `).run(opportunityId, req.user.sub, amount, message);
    return { orderId: result.lastInsertRowid, opportunity };
  });

  let orderResult;
  try {
    orderResult = submitOrder.immediate();
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ message: 'You already have an open order request for this opportunity.' });
    }
    throw error;
  }
  if (orderResult.error === 'not_found') {
    return res.status(404).json({ message: 'Reviewed investment opportunity not found.' });
  }
  if (orderResult.error === 'below_minimum') {
    return res.status(400).json({ message: 'The requested amount is below the opportunity minimum.' });
  }
  if (orderResult.error === 'target_reached') {
    return res.status(409).json({ message: 'The remaining opportunity target is too small for this order.' });
  }

  const user = db.prepare('SELECT name, email FROM users WHERE id = ?').get(req.user.sub);
  const notification = await sendAdminEmailNotification({
    subject: `Investment order request: ${orderResult.opportunity.title}`,
    text: [
      `A non-binding investment order request was submitted for "${orderResult.opportunity.title}".`,
      '',
      `Requested amount: ${amount.toLocaleString('en-NG')} NGN`,
      `Submitted by: ${user.name} <${user.email}>`,
      message ? `Message: ${message}` : '',
      '',
      'No payment or investment was made. Review this request in the administrator dashboard.'
    ].filter(Boolean).join('\n')
  });
  const order = db.prepare(`
    SELECT o.*, p.title AS opportunity_title, u.name AS user_name, u.email AS user_email
    FROM investment_orders o
    INNER JOIN investment_opportunities p ON p.id = o.opportunity_id
    INNER JOIN users u ON u.id = o.user_id
    WHERE o.id = ?
  `).get(orderResult.orderId);
  res.status(201).json({
    order: safeInvestmentOrder(order),
    notification,
    message: notificationSummary(
      'Non-binding order request submitted for review. No payment or investment was made.',
      [notification]
    )
  });
}));

router.get('/investment-orders', requireAuth, asyncHandler(async (req, res) => {
  const orders = await authDatabaseAdapter.all(sharedDatabase, `
    SELECT o.*, p.title AS opportunity_title, u.name AS user_name, u.email AS user_email
    FROM investment_orders o
    INNER JOIN investment_opportunities p ON p.id = o.opportunity_id
    INNER JOIN users u ON u.id = o.user_id
    WHERE o.user_id = ?
    ORDER BY o.created_at DESC, o.id DESC
  `, [req.user.sub]);
  res.json({ orders: orders.map(safeInvestmentOrder) });
}));

router.post('/investment-orders/:id/cancel', requireAuth, (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isSafeInteger(orderId) || orderId < 1) {
    return res.status(400).json({ message: 'A valid order ID is required.' });
  }
  const result = db.prepare(`
    UPDATE investment_orders
    SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND user_id = ? AND status = 'submitted'
  `).run(orderId, req.user.sub);
  if (!result.changes) {
    const order = db.prepare('SELECT status FROM investment_orders WHERE id = ? AND user_id = ?')
      .get(orderId, req.user.sub);
    if (!order) return res.status(404).json({ message: 'Investment order not found.' });
    return res.status(409).json({ message: 'Only submitted investment orders can be cancelled.' });
  }
  res.json({ status: 'cancelled', message: 'Order request cancelled. No payment or investment was made.' });
});

router.post('/admin/investment-orders/:id/review', requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const orderId = Number(req.params.id);
  const status = req.body?.status;
  if (!Number.isSafeInteger(orderId) || orderId < 1) {
    return res.status(400).json({ message: 'A valid order ID is required.' });
  }
  if (!['approved', 'declined'].includes(status)) {
    return res.status(400).json({ message: 'Order status must be approved or declined.' });
  }

  const reviewOrder = db.transaction(() => {
    const order = db.prepare(`
      SELECT o.id, o.status, o.amount, p.title, u.email, u.name
      FROM investment_orders o
      INNER JOIN investment_opportunities p ON p.id = o.opportunity_id
      INNER JOIN users u ON u.id = o.user_id
      WHERE o.id = ?
    `).get(orderId);
    if (!order) return { error: 'not_found' };
    if (order.status !== 'submitted') return { error: 'already_reviewed' };
    db.prepare(`
      UPDATE investment_orders
      SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(status, req.user.sub, orderId);
    db.prepare(`
      INSERT INTO admin_audit_log (actor_id, action, details)
      VALUES (?, ?, ?)
    `).run(req.user.sub, 'investment_order_reviewed', JSON.stringify({ orderId, status }));
    return { order };
  });
  const result = reviewOrder.immediate();
  if (result.error === 'not_found') return res.status(404).json({ message: 'Investment order not found.' });
  if (result.error === 'already_reviewed') return res.status(409).json({ message: 'This investment order has already been reviewed.' });

  const notification = await sendUserEmailNotification({
    email: result.order.email,
    subject: `Investment order request ${status}: ${result.order.title}`,
    text: [
      `Your non-binding order request for "${result.order.title}" has been ${status}.`,
      `Requested amount: ${result.order.amount.toLocaleString('en-NG')} NGN`,
      '',
      'This review is not an investment commitment or allocation. No payment or investment was made.'
    ].join('\n')
  });
  res.json({
    status,
    notification,
    message: notificationSummary(`Order request ${status}. No payment or investment was made.`, [notification])
  });
}));

router.get('/investor-alerts', requireAuth, asyncHandler(async (req, res) => {
  const preferences = await authDatabaseAdapter.get(
    sharedDatabase,
    'SELECT * FROM investor_alert_preferences WHERE user_id = ?',
    [req.user.sub]
  );
  res.json({
    alerts: preferences ? {
      locations: preferences.locations ? preferences.locations.split(',') : [],
      investmentTypes: preferences.investment_types ? preferences.investment_types.split(',') : [],
      minimumInvestment: preferences.minimum_investment,
      maximumInvestment: preferences.maximum_investment,
      emailEnabled: Boolean(preferences.email_enabled)
    } : {
      locations: [],
      investmentTypes: [],
      minimumInvestment: null,
      maximumInvestment: null,
      emailEnabled: true
    }
  });
}));

router.put('/investor-alerts', requireAuth, (req, res) => {
  const locations = Array.isArray(req.body?.locations)
    ? [...new Set(req.body.locations.map((value) => cleanString(value, 80).toLowerCase()).filter(Boolean))].slice(0, 20)
    : null;
  const types = Array.isArray(req.body?.investmentTypes)
    ? [...new Set(req.body.investmentTypes.filter((value) => investorAlertTypes.has(value)))].slice(0, investorAlertTypes.size)
    : null;
  const minimum = parseOptionalAmount(req.body?.minimumInvestment);
  const maximum = parseOptionalAmount(req.body?.maximumInvestment);
  if (
    !locations || !types ||
    Number.isNaN(minimum) || Number.isNaN(maximum) ||
    (minimum != null && maximum != null && minimum > maximum) ||
    typeof req.body?.emailEnabled !== 'boolean'
  ) {
    return res.status(400).json({ message: 'Provide valid locations, investment types, amount limits, and email alert preference.' });
  }
  db.prepare(`
    INSERT INTO investor_alert_preferences (
      user_id, locations, investment_types, minimum_investment, maximum_investment, email_enabled, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET
      locations = excluded.locations,
      investment_types = excluded.investment_types,
      minimum_investment = excluded.minimum_investment,
      maximum_investment = excluded.maximum_investment,
      email_enabled = excluded.email_enabled,
      updated_at = CURRENT_TIMESTAMP
  `).run(
    req.user.sub,
    locations.join(','),
    types.join(','),
    minimum,
    maximum,
    req.body.emailEnabled ? 1 : 0
  );
  res.json({ message: 'Investor alert preferences saved.' });
});

router.post('/admin/investment-opportunities/:id/verify', requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const opportunityId = Number(req.params.id);
  const opportunity = db.prepare('SELECT * FROM investment_opportunities WHERE id = ?').get(opportunityId);
  if (!opportunity) return res.status(404).json({ message: 'Opportunity not found.' });
  if (opportunity.status !== 'pending') {
    return res.status(409).json({ message: 'Only pending opportunities can be published; alerts are sent once.' });
  }
  if (opportunity.is_external && (!opportunity.source_name || !opportunity.source_url)) {
    return res.status(400).json({ message: 'An external opportunity must include its named source and source URL.' });
  }
  db.prepare(`
    UPDATE investment_opportunities
    SET status = 'active', source_verified = CASE WHEN is_external = 1 THEN 1 ELSE source_verified END,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(opportunityId);
  const published = safeOpportunity(
    db.prepare('SELECT * FROM investment_opportunities WHERE id = ?').get(opportunityId)
  );
  const alertResult = await sendOpportunityAlerts(published);
  res.json({
    matchedInvestors: alertResult.matchedInvestors,
    notifications: alertResult.notifications,
    message: notificationSummary('Opportunity reviewed and published.', alertResult.notifications)
  });
}));

router.post('/admin/external-investment-opportunities', requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const title = cleanString(body.title, 120);
  const description = cleanString(body.description, 3000);
  const location = cleanString(body.location, 160);
  const sourceName = cleanString(body.sourceName, 120);
  const sourceUrl = cleanString(body.sourceUrl, 500);
  const investmentType = body.investmentType;
  const minimum = parseOptionalAmount(body.minimumInvestment);
  const target = parseOptionalAmount(body.targetAmount);
  const riskDisclosure = cleanString(body.riskDisclosure, 2000);
  let parsedSourceUrl;
  try {
    parsedSourceUrl = new URL(sourceUrl);
  } catch {
    parsedSourceUrl = null;
  }
  if (
    !title || !description || !location || !sourceName ||
    !parsedSourceUrl || parsedSourceUrl.protocol !== 'https:' ||
    parsedSourceUrl.username || parsedSourceUrl.password ||
    !investmentTypes.has(investmentType) ||
    !Number.isSafeInteger(minimum) || minimum < 1 ||
    Number.isNaN(target) || (target != null && target < minimum) || !riskDisclosure ||
    parsedSourceUrl.username || parsedSourceUrl.password
  ) {
    return res.status(400).json({ message: 'Provide the opportunity details, valid amounts, risk disclosure, named source, and HTTPS source URL.' });
  }
  const result = db.prepare(`
    INSERT INTO investment_opportunities (
      title, description, location, investment_type, minimum_investment, target_amount,
      expected_return, risk_disclosure, source_name, source_url, source_verified,
      is_external, status, owner_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 'active', ?)
  `).run(
    title, description, location, investmentType, minimum, target,
    cleanString(body.expectedReturn, 160), riskDisclosure, sourceName,
    parsedSourceUrl.toString(), req.user.sub
  );
  const opportunity = safeOpportunity(
    db.prepare('SELECT * FROM investment_opportunities WHERE id = ?').get(result.lastInsertRowid)
  );
  const alertResult = await sendOpportunityAlerts(opportunity);
  res.status(201).json({
    opportunity,
    matchedInvestors: alertResult.matchedInvestors,
    notifications: alertResult.notifications,
    message: notificationSummary('Reviewed external opportunity published.', alertResult.notifications)
  });
}));

router.post('/admin/external-property-listings', requireAuth, requireAdmin, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const title = cleanString(body.title, 120);
  const type = body.type;
  const propertyType = cleanString(body.propertyType, 100);
  const location = cleanString(body.location, 160);
  const countryCode = cleanString(body.countryCode, 2).toUpperCase();
  const currency = countryCode ? countryCurrency(countryCode) : cleanString(body.currency, 3).toUpperCase() || 'NGN';
  const description = cleanString(body.description, 3000);
  const sourceName = cleanString(body.sourceName, 120);
  const sourceUrl = cleanString(body.sourceUrl, 500);
  const price = parseOptionalAmount(body.price);
  let parsedSourceUrl;
  try {
    parsedSourceUrl = new URL(sourceUrl);
  } catch {
    parsedSourceUrl = null;
  }
  if (
    !title || !['sale', 'rent', 'lease'].includes(type) || !propertyType ||
    !location || (countryCode && !countryCurrency(countryCode)) || !currency || !description || !sourceName || !parsedSourceUrl ||
    parsedSourceUrl.protocol !== 'https:' || !Number.isSafeInteger(price) || price < 1
  ) {
    return res.status(400).json({ message: 'Provide a property title, sale/rent/lease type, property type, location, positive price, description, named source, and HTTPS source URL.' });
  }
  const result = db.prepare(`
    INSERT INTO listings (
      title, type, property_type, location, country_code, price, currency, description, image_url,
      contact_name, contact_phone, size, owner_id, status, is_verified, is_featured,
      is_external, source_name, source_url
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 'active', 1, 0, 1, ?, ?)
  `).run(
    title,
    type,
    propertyType,
    location,
    countryCode || null,
    price,
    currency,
    description,
    cleanString(body.image, 500),
    sourceName,
    cleanString(body.size, 100),
    req.user.sub,
    sourceName,
    parsedSourceUrl.toString()
  );
  const listing = db.prepare('SELECT * FROM listings WHERE id = ?').get(result.lastInsertRowid);
  db.prepare(`
    INSERT INTO admin_audit_log (actor_id, action, details)
    VALUES (?, ?, ?)
  `).run(req.user.sub, 'external_property_reviewed', JSON.stringify({
    listingId: listing.id,
    sourceName,
    sourceUrl: parsedSourceUrl.toString()
  }));
  const alertResult = await sendPropertyAlerts(listing);
  res.status(201).json({
    listing: {
      id: listing.id,
      title: listing.title,
      type: listing.type,
      propertyType: listing.property_type,
      location: listing.location,
      countryCode: listing.country_code || null,
      price: Number(listing.price),
      currency: listing.currency,
      sourceName: listing.source_name,
      sourceUrl: listing.source_url,
      external: true,
      sourceVerified: true,
      verified: true,
      sample: false
    },
    matchedInvestors: alertResult.matchedInvestors,
    notifications: alertResult.notifications,
    message: notificationSummary('Reviewed external property listing published.', alertResult.notifications)
  });
}));

router.get('/investor-groups', requireAuth, asyncHandler(async (req, res) => {
  const groups = await authDatabaseAdapter.all(sharedDatabase, `
    SELECT g.id, g.name, g.description, g.focus, g.location, g.owner_id, g.created_at,
      u.name AS owner_name, COUNT(m.user_id) AS member_count,
      MAX(CASE WHEN m.user_id = ? THEN 1 ELSE 0 END) AS is_member
    FROM investor_groups g
    INNER JOIN users u ON u.id = g.owner_id
    LEFT JOIN investor_group_members m ON m.group_id = g.id
    WHERE g.status = 'active'
    GROUP BY g.id, g.name, g.description, g.focus, g.location, g.owner_id, g.created_at, u.name
    ORDER BY g.created_at DESC
  `, [req.user.sub]);
  res.json({ groups });
}));

router.post('/investor-groups', requireAuth, (req, res) => {
  const name = cleanString(req.body?.name, 100);
  const description = cleanString(req.body?.description, 2000);
  const focus = cleanString(req.body?.focus, 100);
  const location = cleanString(req.body?.location, 120);
  if (!name || !description || !focus) {
    return res.status(400).json({ message: 'Group name, focus, and description are required.' });
  }
  const createGroup = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO investor_groups (name, description, focus, location, owner_id)
      VALUES (?, ?, ?, ?, ?)
    `).run(name, description, focus, location, req.user.sub);
    db.prepare(`
      INSERT INTO investor_group_members (group_id, user_id, role)
      VALUES (?, ?, 'owner')
    `).run(result.lastInsertRowid, req.user.sub);
    return result.lastInsertRowid;
  });
  const groupId = createGroup();
  res.status(201).json({ group: { id: groupId }, message: 'Investor group created.' });
});

router.post('/investor-groups/:id/join', requireAuth, (req, res) => {
  const groupId = Number(req.params.id);
  const group = db.prepare("SELECT id FROM investor_groups WHERE id = ? AND status = 'active'").get(groupId);
  if (!group) return res.status(404).json({ message: 'Investor group not found.' });
  const result = db.prepare(`
    INSERT INTO investor_group_members (group_id, user_id)
    VALUES (?, ?)
    ON CONFLICT DO NOTHING
  `).run(groupId, req.user.sub);
  res.status(result.changes ? 201 : 200).json({
    joined: true,
    message: result.changes ? 'You joined the investor group.' : 'You are already a group member.'
  });
});

const normalizeSafeInteger = value => {
  if (value == null) return value;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : value;
};

router.get('/investor-groups/:id', requireAuth, asyncHandler(async (req, res) => {
  const groupId = Number(req.params.id);
  const groupRow = await authDatabaseAdapter.get(sharedDatabase, `
    SELECT g.*, u.name AS owner_name FROM investor_groups g
    INNER JOIN users u ON u.id = g.owner_id
    WHERE g.id = ? AND g.status = 'active'
  `, [groupId]);
  if (!groupRow) return res.status(404).json({ message: 'Investor group not found.' });
  const group = {
    ...groupRow,
    id: normalizeSafeInteger(groupRow.id),
    owner_id: normalizeSafeInteger(groupRow.owner_id)
  };
  const membership = await authDatabaseAdapter.get(sharedDatabase, `
    SELECT 1 FROM investor_group_members WHERE group_id = ? AND user_id = ?
  `, [groupId, req.user.sub]);
  if (!membership) return res.status(403).json({ message: 'Join this group to view its discussions and proposals.' });
  const postRows = await authDatabaseAdapter.all(sharedDatabase, `
    SELECT p.id, p.body, p.created_at, u.name AS author_name
    FROM investor_group_posts p INNER JOIN users u ON u.id = p.user_id
    WHERE p.group_id = ? ORDER BY p.created_at
  `, [groupId]);
  const posts = postRows.map(post => ({
    ...post,
    id: normalizeSafeInteger(post.id)
  }));
  const proposalRows = await authDatabaseAdapter.all(sharedDatabase, `
    SELECT p.id, p.title, p.description, p.amount, p.status, p.closes_at, p.created_at,
      p.author_id,
      u.name AS author_name,
      SUM(CASE WHEN v.vote = 'support' THEN 1 ELSE 0 END) AS support_votes,
      SUM(CASE WHEN v.vote = 'oppose' THEN 1 ELSE 0 END) AS oppose_votes,
      MAX(CASE WHEN v.user_id = ? THEN v.vote ELSE NULL END) AS my_vote
    FROM investor_group_proposals p
    INNER JOIN users u ON u.id = p.author_id
    LEFT JOIN investor_group_votes v ON v.proposal_id = p.id
    WHERE p.group_id = ?
    GROUP BY p.id, p.title, p.description, p.amount, p.status, p.closes_at,
      p.created_at, p.author_id, u.name
    ORDER BY p.created_at DESC
  `, [req.user.sub, groupId]);
  const proposals = proposalRows.map(proposal => ({
    ...proposal,
    id: normalizeSafeInteger(proposal.id),
    amount: normalizeSafeInteger(proposal.amount),
    author_id: normalizeSafeInteger(proposal.author_id),
    support_votes: Number(proposal.support_votes),
    oppose_votes: Number(proposal.oppose_votes)
  }));
  res.json({ group, posts, proposals });
}));

router.post('/investor-groups/:id/posts', requireAuth, (req, res) => {
  const groupId = Number(req.params.id);
  const body = cleanString(req.body?.body, 2000);
  if (!body) return res.status(400).json({ message: 'Discussion message is required.' });
  if (!isMember(groupId, req.user.sub)) return res.status(403).json({ message: 'Join the group before posting.' });
  const result = db.prepare(`
    INSERT INTO investor_group_posts (group_id, user_id, body) VALUES (?, ?, ?)
  `).run(groupId, req.user.sub, body);
  res.status(201).json({ post: { id: result.lastInsertRowid, body }, message: 'Discussion post added.' });
});

router.post('/investor-groups/:id/proposals', requireAuth, (req, res) => {
  const groupId = Number(req.params.id);
  const title = cleanString(req.body?.title, 140);
  const description = cleanString(req.body?.description, 3000);
  const amount = parseOptionalAmount(req.body?.amount);
  if (!title || !description || Number.isNaN(amount)) {
    return res.status(400).json({ message: 'Proposal title and description are required; amount must be a non-negative number.' });
  }
  if (!isMember(groupId, req.user.sub)) return res.status(403).json({ message: 'Join the group before proposing an investment.' });
  const result = db.prepare(`
    INSERT INTO investor_group_proposals (group_id, author_id, title, description, amount)
    VALUES (?, ?, ?, ?, ?)
  `).run(groupId, req.user.sub, title, description, amount);
  res.status(201).json({ proposal: { id: result.lastInsertRowid }, message: 'Proposal opened for group discussion and voting.' });
});

router.post('/investor-group-proposals/:id/vote', requireAuth, (req, res) => {
  const proposalId = Number(req.params.id);
  const vote = req.body?.vote;
  if (!['support', 'oppose'].includes(vote)) return res.status(400).json({ message: 'Vote must be support or oppose.' });
  const recordVote = db.transaction(() => {
    const proposal = db.prepare(`
      SELECT id, group_id, status, closes_at FROM investor_group_proposals
      WHERE id = ?
    `).get(proposalId);
    if (!proposal) return { error: 'not_found' };
    if (!isMember(proposal.group_id, req.user.sub)) return { error: 'not_member' };
    if (proposal.status !== 'open' || (proposal.closes_at && Date.parse(proposal.closes_at) <= Date.now())) {
      return { error: 'closed' };
    }
    db.prepare(`
      INSERT INTO investor_group_votes (proposal_id, user_id, vote)
      VALUES (?, ?, ?)
      ON CONFLICT(proposal_id, user_id) DO UPDATE SET
        vote = excluded.vote, updated_at = CURRENT_TIMESTAMP
    `).run(proposalId, req.user.sub, vote);
    return { vote };
  });
  const result = recordVote.immediate();
  if (result.error === 'not_found') return res.status(404).json({ message: 'Proposal not found.' });
  if (result.error === 'not_member') return res.status(403).json({ message: 'Only group members can vote.' });
  if (result.error === 'closed') return res.status(409).json({ message: 'Voting on this proposal is closed.' });
  res.json({ vote, message: 'Your vote was recorded.' });
});

router.post('/investor-group-proposals/:id/close', requireAuth, (req, res) => {
  const proposalId = Number(req.params.id);
  const closeVote = db.transaction(() => {
    const proposal = db.prepare(`
      SELECT p.id, p.group_id, p.author_id, p.status, g.owner_id
      FROM investor_group_proposals p
      INNER JOIN investor_groups g ON g.id = p.group_id
      WHERE p.id = ?
    `).get(proposalId);
    if (!proposal) return { error: 'not_found' };
    if (req.user.sub !== proposal.author_id && req.user.sub !== proposal.owner_id) {
      return { error: 'forbidden' };
    }
    if (proposal.status !== 'open') return { error: 'closed' };
    const votes = db.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN vote = 'support' THEN 1 ELSE 0 END), 0) AS support,
        COALESCE(SUM(CASE WHEN vote = 'oppose' THEN 1 ELSE 0 END), 0) AS oppose
      FROM investor_group_votes WHERE proposal_id = ?
    `).get(proposalId);
    const status = votes.support > votes.oppose ? 'approved' : 'rejected';
    db.prepare('UPDATE investor_group_proposals SET status = ? WHERE id = ?').run(status, proposalId);
    return { status, supportVotes: votes.support, opposeVotes: votes.oppose };
  });
  const result = closeVote.immediate();
  if (result.error === 'not_found') return res.status(404).json({ message: 'Proposal not found.' });
  if (result.error === 'forbidden') {
    return res.status(403).json({ message: 'Only the proposal author or group owner can close voting.' });
  }
  if (result.error === 'closed') return res.status(409).json({ message: 'Voting is already closed.' });
  res.json({
    status: result.status,
    supportVotes: result.supportVotes,
    opposeVotes: result.opposeVotes,
    message: `Proposal ${result.status} by majority of votes cast. This records a group preference only; no investment or transaction was made.`
  });
});

router.post('/cleaning-requests', requireAuth, (req, res) => {
  const listingId = Number(req.body?.listingId);
  const location = cleanString(req.body?.location, 160);
  const details = cleanString(req.body?.details, 2000);
  const requestedDate = typeof req.body?.requestedDate === 'string'
    ? req.body.requestedDate.trim()
    : '';
  const listing = db.prepare(`
    SELECT id FROM listings WHERE id = ? AND type = 'cleaning' AND status = 'active'
  `).get(listingId);
  if (!listing) return res.status(404).json({ message: 'Active cleaning service listing not found.' });
  const parsedDate = requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
    ? new Date(`${requestedDate}T00:00:00.000Z`)
    : null;
  const validDate = !requestedDate || (
    parsedDate &&
    Number.isFinite(parsedDate.getTime()) &&
    parsedDate.toISOString().slice(0, 10) === requestedDate &&
    parsedDate.getTime() >= Date.parse(new Date().toISOString().slice(0, 10))
  );
  if (!location || !details || !validDate) {
    return res.status(400).json({ message: 'Provide a service location, request details, and a valid optional date.' });
  }
  const result = db.prepare(`
    INSERT INTO cleaning_service_requests (listing_id, requester_id, requested_date, location, details)
    VALUES (?, ?, ?, ?, ?)
  `).run(listingId, req.user.sub, requestedDate || null, location, details);
  res.status(201).json({
    request: { id: result.lastInsertRowid, status: 'requested' },
    message: 'Service request sent to the cleaner for follow-up. No booking or payment was made.'
  });
});

router.get('/cleaning-requests', requireAuth, asyncHandler(async (req, res) => {
  const requests = await authDatabaseAdapter.all(sharedDatabase, `
    SELECT r.id, r.listing_id, r.requested_date, r.location, r.details, r.status, r.created_at,
      r.requester_id, l.owner_id AS provider_id, l.title AS service_title, u.name AS requester_name
    FROM cleaning_service_requests r
    INNER JOIN listings l ON l.id = r.listing_id
    INNER JOIN users u ON u.id = r.requester_id
    WHERE r.requester_id = ? OR l.owner_id = ?
    ORDER BY r.created_at DESC
  `, [req.user.sub, req.user.sub]);
  res.json({ requests });
}));

router.patch('/cleaning-requests/:id', requireAuth, (req, res) => {
  const requestId = Number(req.params.id);
  const status = req.body?.status;
  if (!['acknowledged', 'declined', 'completed'].includes(status)) {
    return res.status(400).json({ message: 'Status must be acknowledged, declined, or completed.' });
  }
  const request = db.prepare(`
    SELECT r.id, r.status, r.requester_id, l.owner_id FROM cleaning_service_requests r
    INNER JOIN listings l ON l.id = r.listing_id
    WHERE r.id = ? AND (l.owner_id = ? OR r.requester_id = ?)
  `).get(requestId, req.user.sub, req.user.sub);
  if (!request) return res.status(404).json({ message: 'Service request not found for this account.' });
  if (status === 'completed') {
    if (Number(request.requester_id) !== Number(req.user.sub)) {
      return res.status(403).json({ message: 'Only the customer can confirm service completion.' });
    }
    if (request.status !== 'acknowledged') {
      return res.status(409).json({ message: 'Only an acknowledged service request can be confirmed complete.' });
    }
    db.prepare(`
      UPDATE cleaning_service_requests SET status = 'completed', completed_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(requestId);
    return res.json({
      status,
      message: 'Service completion confirmed. The provider may be invoiced according to the configured commission terms.'
    });
  }
  if (Number(request.owner_id) !== Number(req.user.sub)) {
    return res.status(403).json({ message: 'Only the listed provider can acknowledge or decline this request.' });
  }
  if (request.status !== 'requested') return res.status(409).json({ message: 'This service request has already been updated.' });
  db.prepare('UPDATE cleaning_service_requests SET status = ? WHERE id = ?').run(status, requestId);
  res.json({
    status,
    message: status === 'acknowledged'
      ? 'Request acknowledged. Contact the customer to confirm availability and terms; no booking or payment was made.'
      : 'Request declined.'
  });
});

module.exports = router;
