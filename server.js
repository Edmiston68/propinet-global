require('dotenv').config();
const {
  isProductionEnvironment,
  parseTrustProxySetting,
  validateJwtSecretEnvironment,
  validateAgeRecipient
} = require('./src/runtime-environment');
const { assertBackupTransferApproved } = require('./src/backup-transfer-approval');
const { parseStagingEmailAllowlist, normalizeEmail } = require('./src/staging-email-isolation');
const { parseAllowedOrigins, assertNotProductionStagingOrigin, assertApprovedStagingOrigin } = require('./src/origins');
const { createLaunchFeatureGate, getLaunchFeatures } = require('./src/launch-features');
const createAsyncDatabase = require('./src/async-database');
const port = Number(process.env.PORT || 3000);
const productionEnvironment = isProductionEnvironment(process.env);
validateJwtSecretEnvironment(process.env);
const trustProxy = parseTrustProxySetting(process.env.TRUST_PROXY);
const allowedOrigins = parseAllowedOrigins(process.env.CORS_ORIGIN, {
  port,
  production: productionEnvironment
});
if (process.env.STAGING_BACKUP_ENABLED === 'true' || String(process.env.STAGING_EMAIL_ONLY || '').trim() === 'true') {
  for (const origin of allowedOrigins) assertNotProductionStagingOrigin(origin);
  if (productionEnvironment) {
    if (allowedOrigins.size !== 1 || String(process.env.CORS_ORIGIN || '').split(',').length !== 1) {
      throw new Error('Staging requires exactly one approved CORS origin.');
    }
    assertApprovedStagingOrigin([...allowedOrigins][0]);
  }
}
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const path = require('path');
const {
  logNotificationConfiguration,
  notificationSummary,
  sendAdminEmailNotification,
  sendEnquiryNotifications,
  sendPasswordResetEmail
} = require('./src/notifications');
if (process.env.DATABASE_BACKEND === 'postgres') {
  throw new Error(
    'PostgreSQL application startup is unavailable until all application database callers are integrated.'
  );
}
const databaseEnvironment = productionEnvironment
  ? { ...process.env, NODE_ENV: 'production' }
  : process.env;
if (productionEnvironment || process.env.DATABASE_BACKEND) {
  createAsyncDatabase.resolveDatabaseConfig(databaseEnvironment);
}
require('./src/sqlite-mount-check').validateSqliteMount(process.env);
const validateStagingBackupSettings = () => {
  const enabled = process.env.STAGING_BACKUP_ENABLED;
  if (!enabled || enabled === 'false') return null;
  if (enabled !== 'true' || process.env.DATABASE_BACKEND !== 'sqlite' || !process.env.DATABASE_PATH) {
    throw new Error('Staging backup requires explicit SQLite configuration.');
  }
  try {
    assertBackupTransferApproved(process.env);
  } catch {
    throw new Error('Staging backup requires explicit approval for the immediate encrypted R2 write.');
  }
  const recipient = process.env.BACKUP_AGE_RECIPIENT;
  const alertCommand = process.env.BACKUP_ALERT_COMMAND;
  if (!recipient || !/^age1\S+$/.test(recipient) || !alertCommand || !path.isAbsolute(alertCommand)) {
    throw new Error('Staging backup requires an age public recipient and an absolute alert adapter path.');
  }
  if (String(process.env.STAGING_EMAIL_ONLY || '').trim() === 'true'
    && alertCommand !== path.join(__dirname, 'scripts', 'backup-alert.js')) {
    throw new Error('Staging email-only backups require the bundled recovery alert adapter.');
  }
  if (alertCommand === path.join(__dirname, 'scripts', 'backup-alert.js')
    && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(process.env.BACKUP_ALERT_EMAIL || '').trim())) {
    throw new Error('Staging backup requires a valid recovery alert email.');
  }
  if (alertCommand === path.join(__dirname, 'scripts', 'backup-alert.js')
    && String(process.env.STAGING_EMAIL_ONLY || '').trim() === 'true'
    && !parseStagingEmailAllowlist(process.env.STAGING_EMAIL_ALLOWLIST)
      .has(normalizeEmail(process.env.BACKUP_ALERT_EMAIL))) {
    throw new Error('Staging backup recovery alert email must be in STAGING_EMAIL_ALLOWLIST.');
  }
  require('node:fs').accessSync(alertCommand, require('node:fs').constants.X_OK);
  validateAgeRecipient(recipient);
  require('./scripts/transfer-r2-backup').createAdapter();
  return { recipient, alertCommand };
};
const stagingBackupSettings = validateStagingBackupSettings();
const stagingBackupPaths = ({ alertCommand }) => {
  const fs = require('node:fs');
  let directory = path.resolve(path.dirname(process.env.DATABASE_PATH));
  const missing = [];
  let dataDirectory;
  for (;;) {
    try {
      dataDirectory = path.join(fs.realpathSync(directory), ...missing);
      break;
    } catch (error) {
      const parent = path.dirname(directory);
      if (error.code !== 'ENOENT' || parent === directory) throw error;
      missing.unshift(path.basename(directory));
      directory = parent;
    }
  }
  const backupDirectory = path.join(dataDirectory, 'backups');
  if (alertCommand === path.join(__dirname, 'scripts', 'backup-alert.js')
    && process.env.BACKUP_ALERT_STATE_DIR !== backupDirectory) {
    throw new Error('BACKUP_ALERT_STATE_DIR must match the private staging backup directory.');
  }
  if (process.env.BACKUP_DIR && (!path.isAbsolute(process.env.BACKUP_DIR)
    || path.resolve(process.env.BACKUP_DIR) !== backupDirectory)) {
    throw new Error('BACKUP_DIR must match the staging SQLite backup directory.');
  }
  return { backupDirectory, exportDirectory: path.join(dataDirectory, 'encrypted-backups') };
};
if (stagingBackupSettings) {
  stagingBackupPaths(stagingBackupSettings);
}
const db = require('./src/db');
const businessRouter = require('./src/business');
const monetizationRouter = require('./src/monetization');
const { AuthError, createAuth, sanitizeUser } = require('./src/auth');
const { countryCurrency } = require('./currency-data');
const { createAuthRateLimits } = require('./src/auth-rate-limit');
const authDatabaseAdapter = require('./src/auth-database');
const securityHeaders = require('./src/security-headers');
const asyncHandler = require('./src/async-handler');

const app = express();
let authDatabase = null;
let authServices = null;
let authRateLimits = null;
let asyncAuthDatabase = null;
const requireAuth = (req, res, next) => authServices.requireAuth(req, res, next);
const requireAdmin = (req, res, next) => authServices.requireAdmin(req, res, next);
const registerRateLimit = (req, res, next) => authRateLimits.register(req, res, next);
const loginRateLimit = (req, res, next) => authRateLimits.login(req, res, next);
const resetRequestRateLimit = (req, res, next) => authRateLimits.resetRequest(req, res, next);
const resetAttemptRateLimit = (req, res, next) => authRateLimits.resetAttempt(req, res, next);
app.disable('x-powered-by');
app.set('trust proxy', trustProxy);

app.use(securityHeaders);
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.has(origin)) {
      callback(null, true);
      return;
    }
    const error = new Error('CORS not allowed for this origin');
    error.status = 403;
    callback(error);
  },
  credentials: true
}));
app.use(express.json({
  limit: '2mb',
  verify: (req, _res, buffer) => {
    req.rawBody = Buffer.from(buffer);
  }
}));
app.use(express.urlencoded({ extended: true }));
app.use(morgan('dev'));
app.use('/api', createLaunchFeatureGate(process.env));

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/app.js', (_req, res) => {
  res.sendFile(path.join(__dirname, 'app.js'));
});

app.get('/currency-data.js', (_req, res) => {
  res.sendFile(path.join(__dirname, 'currency-data.js'));
});

app.get('/phone-data.js', (_req, res) => {
  res.sendFile(path.join(__dirname, 'phone-data.js'));
});

app.get('/styles.css', (_req, res) => {
  res.sendFile(path.join(__dirname, 'styles.css'));
});

app.get('/api-config.js', (_req, res) => {
  res.type('application/javascript').send('window.PROPINET_API_BASE_URL = "";');
});

const safeListing = (listing) => ({
  id: listing.id,
  title: listing.title,
  type: listing.type,
  propertyType: listing.property_type,
  location: listing.location,
  countryCode: listing.country_code || null,
  price: Number(listing.price || 0),
  currency: listing.currency || countryCurrency(listing.country_code) || 'NGN',
  suffix: listing.type === 'rent' || listing.type === 'lease' ? ' / year' : '',
  beds: listing.beds,
  baths: listing.baths,
  size: listing.size,
  image: listing.image_url || '',
  description: listing.description,
  verified: Boolean(listing.is_verified) && !Boolean(listing.is_sample),
  sourceName: listing.source_name || '',
  sourceUrl: listing.source_url || '',
  external: Boolean(listing.is_external),
  sourceVerified: Boolean(listing.is_external) && Boolean(listing.is_verified),
  sample: Boolean(listing.is_sample),
  status: listing.status,
  owner: listing.contact_name || 'Property owner',
  contact: listing.contact_phone || '',
  premiumPlan: listing.premium_plan || '',
  featured: Boolean(listing.is_featured),
  createdAt: listing.created_at,
  updatedAt: listing.updated_at,
  ownerId: listing.owner_id
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'propinet-global-api', timestamp: new Date().toISOString() });
});

app.get('/api/launch-config', (_req, res) => {
  res.json({
    features: getLaunchFeatures(process.env),
    investorGroups: {
      nonBinding: true
    }
  });
});

const isDatabaseReady = () => {
  const legacyReady = typeof db.open === 'boolean'
    ? db.open
    : typeof db.worker?.threadId === 'number' && db.worker.threadId !== -1;
  if (!legacyReady) return false;
  if (asyncAuthDatabase) {
    return typeof asyncAuthDatabase.isReady === 'function' && asyncAuthDatabase.isReady();
  }
  return authDatabase === db;
};

app.get('/api/ready', (_req, res) => {
  const ready = !shutdownRequested && Boolean(server?.listening) && isDatabaseReady();
  res.status(ready ? 200 : 503).json({
    ok: ready,
    service: 'propinet-global-api',
    status: ready ? 'ready' : 'not_ready'
  });
});

app.post('/api/auth/register', registerRateLimit, asyncHandler(async (req, res) => {
  try {
    const result = await authServices.registerUser(req.body || {});
    res.status(201).json(result);
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    res.status(400).json({ message: error.message || 'Registration failed.' });
  }
}));

app.post('/api/auth/login', loginRateLimit, asyncHandler(async (req, res) => {
  try {
    const result = await authServices.loginUser(req.body || {});
    res.json(result);
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    res.status(401).json({ message: error.message || 'Login failed.' });
  }
}));

app.post('/api/auth/password-reset/request', resetRequestRateLimit, (req, res) => {
  const body = req.body || {};
  asyncHandler.track(() => authServices.requestPasswordReset(body)).catch(() => {
    console.error('Password reset request or delivery failed.');
  });
  res.json({ message: 'If an account exists, password reset instructions may be sent.' });
});

app.post('/api/auth/password-reset/confirm', resetAttemptRateLimit, asyncHandler(async (req, res) => {
  try {
    await authServices.resetPassword(req.body || {});
    res.json({ message: 'Password reset. Please log in again.' });
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    res.status(400).json({ message: error.message });
  }
}));

app.post('/api/auth/password', requireAuth, (req, _res, next) => {
  req.body = { ...req.body, email: req.user.email };
  next();
}, loginRateLimit, asyncHandler(async (req, res) => {
  try {
    await authServices.changePassword(
      req.user.sub,
      req.user.authTokenVersion ?? 0,
      req.body
    );
    res.json({ message: 'Password changed. Please log in again.' });
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    res.status(error.message === 'Current password is incorrect.' ? 401 : 400)
      .json({ message: error.message });
  }
}));

app.get('/api/auth/me', requireAuth, asyncHandler(async (req, res) => {
  const user = await authServices.getUserById(req.user.sub);
  if (!user) {
    return res.status(404).json({ message: 'User not found.' });
  }
  res.json({ user });
}));

app.post('/api/auth/logout', requireAuth, asyncHandler(async (req, res) => {
  await authServices.revokeUserTokens(req.user.sub);
  res.json({ message: 'You have been logged out of all active sessions.' });
}));

app.get('/api/listings', (req, res) => {
  db.prepare(`
    UPDATE ad_campaigns SET status = 'expired'
    WHERE status = 'active' AND datetime(ends_at) <= CURRENT_TIMESTAMP
  `).run();
  db.prepare(`
    UPDATE listings SET is_featured = 0, updated_at = CURRENT_TIMESTAMP
    WHERE id IN (SELECT listing_id FROM ad_campaigns WHERE status = 'expired')
      AND NOT EXISTS (
        SELECT 1 FROM ad_campaigns a
        WHERE a.listing_id = listings.id AND a.status = 'active' AND datetime(a.ends_at) > CURRENT_TIMESTAMP
      )
  `).run();

  const typeFilter = req.query.type ? String(req.query.type).toLowerCase() : null;
  let query = `
    SELECT l.*,
      (SELECT p.display_name FROM subscriptions s
        JOIN monetization_plans p ON p.plan_key = s.plan_key
        WHERE s.user_id = l.owner_id AND s.status = 'active' AND datetime(s.ends_at) > CURRENT_TIMESTAMP
          AND s.plan_key IN ('property_owner', 'agent', 'builder', 'engineer', 'cleaner', 'mechanic', 'technician')
        ORDER BY datetime(s.ends_at) DESC LIMIT 1) AS premium_plan
    FROM listings l
    WHERE l.status = 'active'
  `;

  if (typeFilter) {
    query += ` AND LOWER(l.type) = ?`;
  }

  query += `
    ORDER BY l.is_featured DESC, CASE WHEN premium_plan IS NOT NULL THEN 1 ELSE 0 END DESC, l.created_at DESC
  `;

  const rows = typeFilter
    ? db.prepare(query).all(typeFilter)
    : db.prepare(query).all();

  res.json({ listings: rows.map(safeListing) });
});

app.get('/api/listings/:id', asyncHandler(async (req, res) => {
  const listingId = Number(req.params.id);
  if (!Number.isSafeInteger(listingId) || listingId < 1) {
    return res.status(400).json({ message: 'A valid listing ID is required.' });
  }
  const row = await authDatabaseAdapter.get(authDatabase, `
    SELECT l.*,
      (SELECT p.display_name FROM subscriptions s
        JOIN monetization_plans p ON p.plan_key = s.plan_key
        WHERE s.user_id = l.owner_id AND s.status = 'active' AND datetime(s.ends_at) > CURRENT_TIMESTAMP
          AND s.plan_key IN ('property_owner', 'agent', 'builder', 'engineer', 'cleaner', 'mechanic', 'technician')
        ORDER BY datetime(s.ends_at) DESC LIMIT 1) AS premium_plan
    FROM listings l WHERE l.id = ? AND l.status = ?
  `, [listingId, 'active']);
  if (!row) {
    return res.status(404).json({ message: 'Listing not found.' });
  }
  res.json({ listing: safeListing(row) });
}));

app.post('/api/listings', requireAuth, asyncHandler(async (req, res) => {
  const { title, type, propertyType, location, countryCode, price, description, image, owner, contact, beds, baths, size } = req.body || {};
  const allowedTypes = new Set([
    'sale', 'rent', 'lease', 'development', 'vehicle', 'machinery', 'mechanic', 'cleaning', 'builders', 'engineer', 'technician'
  ]);
  const listingCountryCode = String(countryCode || 'NG').trim().toUpperCase();
  const listingCurrency = countryCurrency(listingCountryCode);

  if (!title || !allowedTypes.has(type) || !location || !listingCurrency || !description || !Number.isSafeInteger(Number(price || 0)) || Number(price || 0) < 0) {
    return res.status(400).json({ message: 'Title, type, location, a supported property country, and description are required.' });
  }

  const insert = db.prepare(`
    INSERT INTO listings (
      title, type, property_type, location, country_code, price, currency, description, image_url,
      contact_name, contact_phone, beds, baths, size, owner_id, status, is_verified, is_featured
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 0)
  `);

  const result = insert.run(
    String(title).trim(),
    String(type).trim(),
    String(propertyType || '').trim(),
    String(location).trim(),
    listingCountryCode,
    Number(price || 0),
    listingCurrency,
    String(description).trim(),
    String(image || '').trim(),
    String(owner || '').trim(),
    String(contact || '').trim(),
    Number(beds || 0) || null,
    Number(baths || 0) || null,
    String(size || '').trim(),
    req.user.sub
  );

  db.prepare(`
    INSERT INTO admin_audit_log (actor_id, action, details)
    VALUES (?, ?, ?)
  `).run(req.user.sub, 'listing_created', JSON.stringify({ listingId: result.lastInsertRowid }));

  const created = db.prepare('SELECT * FROM listings WHERE id = ?').get(result.lastInsertRowid);
  const notifications = [await sendAdminEmailNotification({
    subject: `Listing awaiting moderation: ${created.title}`,
    text: `A new listing was submitted for moderation.\n\nTitle: ${created.title}\nLocation: ${created.location}\nSubmitted by: ${req.user.email}`
  })];
  res.status(201).json({
    listing: safeListing(created),
    message: notificationSummary('Listing submitted for moderation.', notifications),
    notifications
  });
}));

app.get('/api/admin/dashboard', requireAuth, requireAdmin, asyncHandler(async (_req, res) => {
  const [
    listings,
    users,
    messages,
    reports,
    investmentOpportunities,
    investmentOrders
  ] = await Promise.all([
    authDatabaseAdapter.all(authDatabase, 'SELECT * FROM listings ORDER BY created_at DESC'),
    authDatabaseAdapter.all(authDatabase, `
      SELECT id, name, email, role, is_admin, created_at
      FROM users
      ORDER BY created_at DESC
    `),
    authDatabaseAdapter.all(authDatabase, `
      SELECT m.*, l.title AS listingTitle
      FROM messages m
      LEFT JOIN listings l ON l.id = m.listing_id
      ORDER BY m.created_at DESC
    `),
    authDatabaseAdapter.all(authDatabase, `
      SELECT r.*, COALESCE(l.title, r.listing_title) AS listingTitle,
        reviewer.name AS reviewedByName
      FROM reports r
      LEFT JOIN listings l ON l.id = r.listing_id
      LEFT JOIN users reviewer ON reviewer.id = r.reviewed_by
      ORDER BY r.created_at DESC
    `),
    authDatabaseAdapter.all(authDatabase, `
      SELECT * FROM investment_opportunities ORDER BY created_at DESC
    `),
    authDatabaseAdapter.all(authDatabase, `
      SELECT o.*, p.title AS opportunityTitle, u.name AS userName, u.email AS userEmail
      FROM investment_orders o
      INNER JOIN investment_opportunities p ON p.id = o.opportunity_id
      INNER JOIN users u ON u.id = o.user_id
      ORDER BY o.created_at DESC, o.id DESC
    `)
  ]);

  res.json({
    stats: {
      totalListings: listings.length,
      activeListings: listings.filter((item) => item.status === 'active').length,
      pendingListings: listings.filter((item) => item.status === 'pending').length,
      totalUsers: users.length,
      totalMessages: messages.length,
      totalReports: reports.length,
      pendingReports: reports.filter((report) => report.status === 'new').length,
      pendingInvestmentOpportunities: investmentOpportunities.filter((item) => item.status === 'pending').length,
      pendingInvestmentOrders: investmentOrders.filter((item) => item.status === 'submitted').length
    },
    listings: listings.map(safeListing),
    users: users.map(sanitizeUser),
    messages,
    reports,
    investmentOpportunities,
    investmentOrders
  });
}));

app.post('/api/admin/reports/:id/review', requireAuth, requireAdmin, (req, res) => {
  const reportId = Number(req.params.id);
  const { status, notes } = req.body || {};
  const reviewNotes = typeof notes === 'string' ? notes.trim() : '';
  if (!Number.isSafeInteger(reportId) || reportId < 1) {
    return res.status(400).json({ message: 'A valid report ID is required.' });
  }
  if (!['reviewed', 'resolved'].includes(status)) {
    return res.status(400).json({ message: 'Report status must be reviewed or resolved.' });
  }
  if (reviewNotes.length > 2000 || (status === 'resolved' && !reviewNotes)) {
    return res.status(400).json({ message: 'A resolution note of at most 2,000 characters is required to resolve a report.' });
  }

  const updateReport = db.transaction(() => {
    const report = db.prepare('SELECT id, status FROM reports WHERE id = ?').get(reportId);
    if (!report) return { error: 'not_found' };
    if (
      (status === 'reviewed' && report.status !== 'new')
      || (status === 'resolved' && report.status !== 'reviewed')
    ) return { error: 'invalid_transition' };

    if (status === 'reviewed') {
      db.prepare(`
        UPDATE reports
        SET status = 'reviewed', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
          review_notes = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'new'
      `).run(req.user.sub, reviewNotes, reportId);
    } else {
      db.prepare(`
        UPDATE reports
        SET status = 'resolved', resolved_at = CURRENT_TIMESTAMP,
          resolution_notes = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'reviewed'
      `).run(reviewNotes, reportId);
    }
    db.prepare(`
      INSERT INTO admin_audit_log (actor_id, action, details)
      VALUES (?, ?, ?)
    `).run(req.user.sub, `report_${status}`, JSON.stringify({ reportId }));
    return { status };
  });
  const result = updateReport();
  if (result.error === 'not_found') return res.status(404).json({ message: 'Report not found.' });
  if (result.error === 'invalid_transition') {
    return res.status(409).json({ message: 'Reports must be reviewed before resolution and cannot be changed after resolution.' });
  }
  res.json({ status: result.status, message: `Report marked ${result.status}.` });
});

app.delete('/api/admin/users/:id', requireAuth, requireAdmin, (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isSafeInteger(userId) || userId < 1) {
    return res.status(400).json({ message: 'A valid user ID is required.' });
  }
  if (userId === Number(req.user.sub)) {
    return res.status(400).json({ message: 'You cannot remove your own administrator account.' });
  }

  const user = db.prepare('SELECT id, is_admin FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ message: 'User not found.' });
  }
  if (user.is_admin) {
    const adminCount = db.prepare('SELECT COUNT(*) AS total FROM users WHERE is_admin = 1').get().total;
    if (adminCount <= 1) {
      return res.status(400).json({ message: 'The last administrator account cannot be removed.' });
    }
  }

  const removeUser = db.transaction(() => {
    db.prepare(`
      INSERT INTO admin_audit_log (actor_id, action, details)
      VALUES (?, ?, ?)
    `).run(req.user.sub, 'user_removed', JSON.stringify({ userId }));
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  });
  removeUser();
  res.json({ message: 'User removed.' });
});

app.post('/api/admin/listings/:id/verify', requireAuth, requireAdmin, (req, res) => {
  const listingId = Number(req.params.id);
  const listing = db.prepare('SELECT * FROM listings WHERE id = ?').get(listingId);
  if (!listing) {
    return res.status(404).json({ message: 'Listing not found.' });
  }
  if (listing.is_sample) {
    return res.status(400).json({ message: 'Illustrative sample listings cannot be verified.' });
  }

  db.prepare(`
    UPDATE listings
    SET is_verified = 1, status = 'active', updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(listingId);

  db.prepare(`
    INSERT INTO admin_audit_log (actor_id, action, details)
    VALUES (?, ?, ?)
  `).run(req.user.sub, 'listing_verified', JSON.stringify({ listingId }));

  res.json({ message: 'Listing verified successfully.' });
});

app.post('/api/admin/listings/:id/remove', requireAuth, requireAdmin, (req, res) => {
  const listingId = Number(req.params.id);
  const listing = db.prepare('SELECT * FROM listings WHERE id = ?').get(listingId);
  if (!listing) {
    return res.status(404).json({ message: 'Listing not found.' });
  }

  db.prepare(`
    UPDATE listings
    SET status = 'removed', updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(listingId);

  db.prepare(`
    INSERT INTO admin_audit_log (actor_id, action, details)
    VALUES (?, ?, ?)
  `).run(req.user.sub, 'listing_removed', JSON.stringify({ listingId }));

  res.json({ message: 'Listing removed.' });
});

app.post('/api/messages', requireAuth, asyncHandler(async (req, res) => {
  const { listingId, message } = req.body || {};
  const parsedListingId = Number(listingId);
  const cleanMessage = typeof message === 'string' ? message.trim() : '';

  if (!Number.isSafeInteger(parsedListingId) || parsedListingId < 1 || !cleanMessage) {
    return res.status(400).json({ message: 'A valid listing and enquiry message are required.' });
  }

  const listing = db.prepare(`
    SELECT l.id, l.title, l.location, l.contact_phone, l.owner_id, l.is_sample, l.is_external,
      u.email AS owner_email
    FROM listings l
    LEFT JOIN users u ON u.id = l.owner_id
    WHERE l.id = ? AND l.status = ?
  `).get(parsedListingId, 'active');
  if (!listing) {
    return res.status(404).json({ message: 'Active listing not found.' });
  }
  if (listing.is_external) {
    return res.status(400).json({ message: 'Contact the external listing publisher through the linked source.' });
  }

  const sender = db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(req.user.sub);
  if (!sender) {
    return res.status(401).json({ message: 'Your account is no longer available. Please log in again.' });
  }

  const result = db.prepare(`
    INSERT INTO messages (listing_id, sender_id, sender_name, sender_email, message)
    VALUES (?, ?, ?, ?, ?)
  `).run(parsedListingId, sender.id, sender.name, sender.email, cleanMessage);

  const notifications = await sendEnquiryNotifications({
    listing,
    ownerEmail: listing.owner_email,
    sender,
    message: cleanMessage
  });
  res.status(201).json({
    id: result.lastInsertRowid,
    message: notificationSummary('Enquiry saved.', notifications),
    notifications
  });
}));

app.get('/api/messages', requireAuth, asyncHandler(async (req, res) => {
  const rows = await authDatabaseAdapter.all(authDatabase, `
    SELECT m.id, m.listing_id, m.sender_id, m.sender_name, m.sender_email,
      m.message, m.status, m.created_at,
      l.title AS listing_title, l.owner_id,
      owner.name AS owner_name, owner.email AS owner_email
    FROM messages m
    INNER JOIN listings l ON l.id = m.listing_id
    LEFT JOIN users owner ON owner.id = l.owner_id
    WHERE m.sender_id = ? OR l.owner_id = ?
    ORDER BY m.created_at DESC, m.id DESC
  `, [req.user.sub, req.user.sub]);
  res.json({
    messages: rows.map((row) => ({
      id: row.id,
      listingId: row.listing_id,
      listingTitle: row.listing_title,
      senderId: row.sender_id,
      senderName: row.sender_name,
      senderEmail: row.sender_email,
      ownerId: row.owner_id,
      ownerName: row.owner_name || 'Property owner',
      ownerEmail: row.owner_email || '',
      message: row.message,
      status: row.status,
      direction: Number(row.sender_id) === Number(req.user.sub) ? 'sent' : 'received',
      createdAt: row.created_at
    }))
  });
}));

app.patch('/api/messages/:id', requireAuth, (req, res) => {
  const messageId = Number(req.params.id);
  const status = req.body?.status;
  if (!Number.isSafeInteger(messageId) || messageId < 1) {
    return res.status(400).json({ message: 'A valid enquiry ID is required.' });
  }
  if (!['responded', 'closed'].includes(status)) {
    return res.status(400).json({ message: 'Status must be responded or closed.' });
  }

  const message = db.prepare(`
    SELECT m.id, m.status, m.sender_id, l.owner_id
    FROM messages m
    INNER JOIN listings l ON l.id = m.listing_id
    WHERE m.id = ?
  `).get(messageId);
  if (!message || Number(message.owner_id) !== Number(req.user.sub)) {
    return res.status(404).json({ message: 'Enquiry not found for this listing owner.' });
  }
  if (message.status === 'closed') {
    return res.status(409).json({ message: 'This enquiry is already closed.' });
  }

  db.prepare('UPDATE messages SET status = ? WHERE id = ?').run(status, messageId);
  res.json({
    status,
    message: status === 'responded'
      ? 'Enquiry marked responded. Contact the sender directly to continue the conversation.'
      : 'Enquiry closed.'
  });
});

app.post('/api/reports', requireAuth, asyncHandler(async (req, res) => {
  const { listingId, listingTitle, reason, email } = req.body || {};
  const parsedListingId = listingId == null ? null : Number(listingId);

  if (typeof reason !== 'string' || !reason.trim()) {
    return res.status(400).json({ message: 'A report reason is required.' });
  }

  if (parsedListingId !== null && (!Number.isSafeInteger(parsedListingId) || parsedListingId < 1)) {
    return res.status(400).json({ message: 'A valid listing ID is required.' });
  }

  if (parsedListingId !== null) {
    const listing = db.prepare('SELECT id FROM listings WHERE id = ? AND status = ?').get(parsedListingId, 'active');
    if (!listing) {
      return res.status(404).json({ message: 'Active listing not found.' });
    }
  }

  const result = db.prepare(`
    INSERT INTO reports (listing_id, listing_title, reason, email)
    VALUES (?, ?, ?, ?)
  `).run(
    parsedListingId,
    typeof listingTitle === 'string' ? listingTitle.trim() || null : null,
    String(reason).trim(),
    typeof email === 'string' ? email.trim() : ''
  );

  const notifications = [await sendAdminEmailNotification({
    subject: `Propinet report received: ${String(reason).trim()}`,
    text: [
      'A new listing report was submitted.',
      '',
      `Listing: ${typeof listingTitle === 'string' ? listingTitle.trim() || 'General concern' : 'General concern'}`,
      `Reason: ${String(reason).trim()}`,
      `Reporter email: ${typeof email === 'string' ? email.trim() || 'Not provided' : 'Not provided'}`
    ].join('\n')
  })];
  res.status(201).json({
    id: result.lastInsertRowid,
    message: notificationSummary('Report saved for moderation.', notifications),
    notifications
  });
}));

app.post('/api/saved-listings/:listingId', requireAuth, (req, res) => {
  const listingId = Number(req.params.listingId);
  if (!Number.isSafeInteger(listingId) || listingId < 1) {
    return res.status(400).json({ message: 'A valid listing ID is required.' });
  }
  const listing = db.prepare('SELECT id FROM listings WHERE id = ? AND status = ?').get(listingId, 'active');
  if (!listing) {
    return res.status(404).json({ message: 'Listing not found.' });
  }

  const existing = db.prepare('SELECT id FROM saved_listings WHERE user_id = ? AND listing_id = ?').get(req.user.sub, listingId);
  if (existing) {
    db.prepare('DELETE FROM saved_listings WHERE id = ?').run(existing.id);
    return res.json({ saved: false, message: 'Listing removed from saved items.' });
  }

  db.prepare('INSERT INTO saved_listings (user_id, listing_id) VALUES (?, ?)').run(req.user.sub, listingId);
  res.status(201).json({ saved: true, message: 'Listing saved.' });
});

app.get('/api/saved-listings', requireAuth, asyncHandler(async (req, res) => {
  const rows = await authDatabaseAdapter.all(authDatabase, `
    SELECT l.*
    FROM saved_listings s
    INNER JOIN listings l ON l.id = s.listing_id
    WHERE s.user_id = ? AND l.status = 'active'
    ORDER BY s.created_at DESC
  `, [req.user.sub]);

  res.json({ listings: rows.map(safeListing) });
}));

app.use('/api', monetizationRouter);
app.use('/api', businessRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ message: 'API endpoint not found.' });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.use((error, _req, res, _next) => {
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500
    ? error.status
    : 500;
  if (status >= 500) console.error(error);
  const message = status === 403
    ? error.message
    : status === 413
      ? 'Request body is too large.'
      : status === 400
        ? 'Invalid request body.'
        : status >= 500 ? 'Internal server error.' : 'Invalid request.';
  res.status(status).json({ message });
});

let server;
let startupPromise;
let shutdownPromise;
let shutdownRequested = false;
let shutdownStarted = false;
let synchronousDatabaseClosed = false;
let backupScheduler;
const stagingBackupConfiguration = () => {
  if (!stagingBackupSettings) return null;
  const { recipient, alertCommand } = stagingBackupSettings;
  const fs = require('node:fs');
  const { backupDirectory, exportDirectory } = stagingBackupPaths(stagingBackupSettings);
  for (const directory of [backupDirectory, exportDirectory]) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0
      || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
      throw new Error('Staging backup directories must be private and owned by the service user.');
    }
  }
  return {
    options: {
      source: process.env.DATABASE_PATH,
      destDir: backupDirectory,
      exportDir: exportDirectory,
      recipient,
      transferCommand: path.join(__dirname, 'scripts', 'transfer-r2-backup.js')
    },
    intervalSeconds: 43200,
    alertCommand,
    statusFile: path.join(backupDirectory, 'status.json'),
    onFatal: () => { process.exitCode = 1; shutdown(); }
  };
};
const onListening = () => {
  const address = server.address();
  const listeningPort = address && typeof address === 'object' ? address.port : port;
  console.log(`Propinet Global API running on http://localhost:${listeningPort}`);
  logNotificationConfiguration();
};

const startServer = async () => {
  const localPostgresConfigured = Boolean(
    process.env.LOCAL_POSTGRES_URL
    || process.env.LOCAL_POSTGRES_DATABASE
    || process.env.LOCAL_POSTGRES_SCHEMA
    || process.env.LOCAL_POSTGRES_ENABLED === 'true'
  );
  const useAsyncSqlite = !localPostgresConfigured;

  if (useAsyncSqlite) {
    asyncAuthDatabase = await createAsyncDatabase(databaseEnvironment);
    authDatabase = asyncAuthDatabase;
  } else {
    authDatabase = db;
  }
  if (shutdownRequested) {
    const database = asyncAuthDatabase;
    asyncAuthDatabase = null;
    await database?.close();
    return null;
  }
  authServices = createAuth(authDatabase, {
    deliverPasswordReset: async delivery => {
      const result = await sendPasswordResetEmail(delivery);
      if (result.status !== 'sent') console.error('Password reset email was not delivered.');
    }
  });
  authRateLimits = createAuthRateLimits(authDatabase);
  businessRouter.setSharedDatabase(authDatabase);
  monetizationRouter.setSharedDatabase(authDatabase);
  const backupConfig = stagingBackupConfiguration();

  server = productionEnvironment
    ? app.listen(port)
    : app.listen(port, process.env.HOST);
  await new Promise((resolve, reject) => {
    const handleError = error => {
      server.off('listening', handleListening);
      reject(error);
    };
    const handleListening = () => {
      server.off('error', handleError);
      if (!shutdownRequested) onListening();
      resolve();
    };
    server.once('error', handleError);
    server.once('listening', handleListening);
  });
  if (backupConfig && !shutdownRequested) {
    backupScheduler = require('./scripts/schedule-sqlite-backup').startScheduler(backupConfig);
  }
  return server;
};

const closeServer = () => {
  shutdownRequested = true;
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    const errors = [];
    if (server?.listening) {
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    }
    await asyncHandler.waitForIdle();
    if (backupScheduler) {
      try {
        if (!await backupScheduler.stop()) {
          errors.push(new Error('Last backup cycle failed.'));
        }
      } catch (error) {
        errors.push(error);
      }
    }
    if (asyncAuthDatabase) {
      const database = asyncAuthDatabase;
      asyncAuthDatabase = null;
      try {
        await database.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (!synchronousDatabaseClosed) {
      synchronousDatabaseClosed = true;
      try {
        db.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) {
      throw new AggregateError(errors, 'Application shutdown failed to close every resource.');
    }
  })();
  return shutdownPromise;
};

const shutdown = () => {
  if (shutdownStarted) return;
  shutdownStarted = true;
  shutdownRequested = true;
  const deadline = setTimeout(() => {
    console.error('Application shutdown exceeded 30 seconds; forcing process exit.');
    process.exit(1);
  }, 30000);
  deadline.unref();
  const cleanup = startupPromise
    ? startupPromise.then(() => closeServer(), () => closeServer())
    : closeServer();
  cleanup.then(
    () => clearTimeout(deadline),
    error => {
      console.error('Application shutdown failed.', error?.code || error?.name || 'Unknown error');
      process.exitCode = 1;
    }
  );
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

startupPromise = (async () => {
  try {
    await startServer();
  } catch (error) {
    console.error('Application startup failed.', error?.message || error?.code || error?.name || 'Unknown error');
    process.exitCode = 1;
    try {
      await closeServer();
    } catch (closeError) {
      console.error(
        'Application startup cleanup failed.',
        closeError?.code || closeError?.name || 'Unknown error'
      );
    }
  }
})();
