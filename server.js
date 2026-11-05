require('dotenv').config();
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const path = require('path');
const {
  logNotificationConfiguration,
  notificationSummary,
  sendAdminEmailNotification,
  sendEnquiryNotifications
} = require('./src/notifications');
const db = require('./src/db');
const businessRouter = require('./src/business');
const monetizationRouter = require('./src/monetization');
const { registerUser, loginUser, requireAuth, requireAdmin, getUserById, sanitizeUser } = require('./src/auth');

const app = express();
const port = Number(process.env.PORT || 3000);
const allowedOrigins = new Set([
  `http://localhost:${port}`,
  `http://127.0.0.1:${port}`,
  ...(process.env.CORS_ORIGIN || '').split(',').map((value) => value.trim()).filter(Boolean)
]);

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.has(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error('CORS not allowed for this origin'));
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

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/app.js', (_req, res) => {
  res.sendFile(path.join(__dirname, 'app.js'));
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
  price: Number(listing.price || 0),
  currency: listing.currency || 'NGN',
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

app.post('/api/auth/register', async (req, res) => {
  try {
    const result = await registerUser(req.body || {});
    res.status(201).json(result);
  } catch (error) {
    res.status(400).json({ message: error.message || 'Registration failed.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const result = await loginUser(req.body || {});
    res.json(result);
  } catch (error) {
    res.status(401).json({ message: error.message || 'Login failed.' });
  }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const user = getUserById(req.user.sub);
  if (!user) {
    return res.status(404).json({ message: 'User not found.' });
  }
  res.json({ user });
});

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
  const rows = db.prepare(`
    SELECT l.*,
      (SELECT p.display_name FROM subscriptions s
        JOIN monetization_plans p ON p.plan_key = s.plan_key
        WHERE s.user_id = l.owner_id AND s.status = 'active' AND datetime(s.ends_at) > CURRENT_TIMESTAMP
          AND s.plan_key IN ('agent', 'builder', 'engineer', 'cleaner', 'mechanic', 'technician')
        ORDER BY datetime(s.ends_at) DESC LIMIT 1) AS premium_plan
    FROM listings l
    WHERE l.status = 'active'
    ORDER BY l.is_featured DESC, l.created_at DESC
  `).all();

  res.json({ listings: rows.map(safeListing) });
});

app.get('/api/listings/:id', (req, res) => {
  const listingId = Number(req.params.id);
  if (!Number.isSafeInteger(listingId) || listingId < 1) {
    return res.status(400).json({ message: 'A valid listing ID is required.' });
  }
  const row = db.prepare(`
    SELECT l.*,
      (SELECT p.display_name FROM subscriptions s
        JOIN monetization_plans p ON p.plan_key = s.plan_key
        WHERE s.user_id = l.owner_id AND s.status = 'active' AND datetime(s.ends_at) > CURRENT_TIMESTAMP
          AND s.plan_key IN ('agent', 'builder', 'engineer', 'cleaner', 'mechanic', 'technician')
        ORDER BY datetime(s.ends_at) DESC LIMIT 1) AS premium_plan
    FROM listings l WHERE l.id = ? AND l.status = ?
  `).get(listingId, 'active');
  if (!row) {
    return res.status(404).json({ message: 'Listing not found.' });
  }
  res.json({ listing: safeListing(row) });
});

app.post('/api/listings', requireAuth, async (req, res) => {
  const { title, type, propertyType, location, price, description, image, owner, contact, beds, baths, size } = req.body || {};
  const allowedTypes = new Set([
    'sale', 'rent', 'lease', 'development', 'vehicle', 'machinery', 'mechanic', 'cleaning'
  ]);

  if (!title || !allowedTypes.has(type) || !location || !description || !Number.isSafeInteger(Number(price || 0)) || Number(price || 0) < 0) {
    return res.status(400).json({ message: 'Title, type, location and description are required.' });
  }

  const insert = db.prepare(`
    INSERT INTO listings (
      title, type, property_type, location, price, currency, description, image_url,
      contact_name, contact_phone, beds, baths, size, owner_id, status, is_verified, is_featured
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 0)
  `);

  const result = insert.run(
    String(title).trim(),
    String(type).trim(),
    String(propertyType || '').trim(),
    String(location).trim(),
    Number(price || 0),
    'NGN',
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
});

app.get('/api/admin/dashboard', requireAuth, requireAdmin, (req, res) => {
  const listings = db.prepare('SELECT * FROM listings ORDER BY created_at DESC').all();
  const users = db.prepare('SELECT id, name, email, role, is_admin, created_at FROM users ORDER BY created_at DESC').all();
  const messages = db.prepare(`
    SELECT m.*, l.title AS listingTitle
    FROM messages m
    LEFT JOIN listings l ON l.id = m.listing_id
    ORDER BY m.created_at DESC
  `).all();
  const reports = db.prepare(`
    SELECT r.*, COALESCE(l.title, r.listing_title) AS listingTitle
    FROM reports r
    LEFT JOIN listings l ON l.id = r.listing_id
    ORDER BY r.created_at DESC
  `).all();
  const investmentOpportunities = db.prepare(`
    SELECT * FROM investment_opportunities ORDER BY created_at DESC
  `).all();
  const investmentOrders = db.prepare(`
    SELECT o.*, p.title AS opportunityTitle, u.name AS userName, u.email AS userEmail
    FROM investment_orders o
    INNER JOIN investment_opportunities p ON p.id = o.opportunity_id
    INNER JOIN users u ON u.id = o.user_id
    ORDER BY o.created_at DESC, o.id DESC
  `).all();

  res.json({
    stats: {
      totalListings: listings.length,
      activeListings: listings.filter((item) => item.status === 'active').length,
      pendingListings: listings.filter((item) => item.status === 'pending').length,
      totalUsers: users.length,
      totalMessages: messages.length,
      totalReports: reports.length,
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

app.post('/api/messages', requireAuth, async (req, res) => {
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
});

app.get('/api/messages', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT m.id, m.listing_id, m.sender_id, m.sender_name, m.sender_email,
      m.message, m.status, m.created_at,
      l.title AS listing_title, l.owner_id,
      owner.name AS owner_name, owner.email AS owner_email
    FROM messages m
    INNER JOIN listings l ON l.id = m.listing_id
    LEFT JOIN users owner ON owner.id = l.owner_id
    WHERE m.sender_id = ? OR l.owner_id = ?
    ORDER BY m.created_at DESC, m.id DESC
  `).all(req.user.sub, req.user.sub);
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
});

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

app.post('/api/reports', requireAuth, async (req, res) => {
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
});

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

app.get('/api/saved-listings', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT l.*
    FROM saved_listings s
    INNER JOIN listings l ON l.id = s.listing_id
    WHERE s.user_id = ? AND l.status = 'active'
    ORDER BY s.created_at DESC
  `).all(req.user.sub);

  res.json({ listings: rows.map(safeListing) });
});

app.use('/api', monetizationRouter);
app.use('/api', businessRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ message: 'API endpoint not found.' });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ message: 'Internal server error.' });
});

app.listen(port, () => {
  console.log(`Propinet Global API running on http://localhost:${port}`);
  logNotificationConfiguration();
});
