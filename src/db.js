const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

if (process.env.NODE_ENV === 'production') {
  const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || '';
  if (!adminEmail || !adminPassword || adminPassword === 'Admin@1234' || adminPassword.length < 12) {
    throw new Error('Production requires ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters that is not the development default.');
  }
}

const dbPath = process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'propinet.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'buyer',
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS listings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    type TEXT NOT NULL,
    property_type TEXT,
    location TEXT NOT NULL,
    price INTEGER DEFAULT 0,
    currency TEXT DEFAULT 'NGN',
    description TEXT NOT NULL,
    image_url TEXT,
    contact_name TEXT,
    contact_phone TEXT,
    is_verified INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    is_featured INTEGER NOT NULL DEFAULT 0,
    beds INTEGER,
    baths INTEGER,
    size TEXT,
    owner_id INTEGER,
    is_sample INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER NOT NULL,
    sender_id INTEGER,
    sender_name TEXT NOT NULL,
    sender_email TEXT NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'responded', 'closed')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER,
    listing_title TEXT,
    reason TEXT NOT NULL,
    email TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS saved_listings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    listing_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, listing_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS investment_opportunities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    location TEXT NOT NULL,
    investment_type TEXT NOT NULL,
    minimum_investment INTEGER NOT NULL,
    target_amount INTEGER,
    expected_return TEXT,
    risk_disclosure TEXT NOT NULL,
    source_name TEXT,
    source_url TEXT,
    source_verified INTEGER NOT NULL DEFAULT 0,
    is_external INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    owner_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS investor_alert_preferences (
    user_id INTEGER PRIMARY KEY,
    locations TEXT NOT NULL DEFAULT '',
    investment_types TEXT NOT NULL DEFAULT '',
    minimum_investment INTEGER,
    maximum_investment INTEGER,
    email_enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS investment_interests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    opportunity_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(opportunity_id, user_id),
    FOREIGN KEY (opportunity_id) REFERENCES investment_opportunities(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS investment_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    opportunity_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    message TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'submitted'
      CHECK (status IN ('submitted', 'approved', 'declined', 'cancelled')),
    reviewed_by INTEGER,
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (opportunity_id) REFERENCES investment_opportunities(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS investment_orders_one_open_per_user
    ON investment_orders (opportunity_id, user_id)
    WHERE status IN ('submitted', 'approved');

  CREATE TABLE IF NOT EXISTS investor_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    focus TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    owner_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS investor_group_members (
    group_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, user_id),
    FOREIGN KEY (group_id) REFERENCES investor_groups(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS investor_group_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (group_id) REFERENCES investor_groups(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS investor_group_proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    amount INTEGER,
    status TEXT NOT NULL DEFAULT 'open',
    closes_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (group_id) REFERENCES investor_groups(id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS investor_group_votes (
    proposal_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    vote TEXT NOT NULL CHECK (vote IN ('support', 'oppose')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (proposal_id, user_id),
    FOREIGN KEY (proposal_id) REFERENCES investor_group_proposals(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS cleaning_service_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER NOT NULL,
    requester_id INTEGER NOT NULL,
    requested_date TEXT,
    location TEXT NOT NULL,
    details TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'requested',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE CASCADE,
    FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS admin_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER,
    action TEXT NOT NULL,
    details TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS monetization_plans (
    plan_key TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL,
    monthly_price INTEGER NOT NULL DEFAULT 0,
    annual_price INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'NGN',
    benefits TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS monetization_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS billing_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    currency TEXT NOT NULL DEFAULT 'NGN',
    status TEXT NOT NULL DEFAULT 'pending',
    provider TEXT,
    provider_reference TEXT,
    description TEXT NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}',
    receipt_number TEXT UNIQUE,
    consent_at TEXT,
    paid_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
  );

  CREATE INDEX IF NOT EXISTS billing_transactions_user_created
    ON billing_transactions (user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS billing_transactions_status
    ON billing_transactions (status, type);

  CREATE TABLE IF NOT EXISTS subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    plan_key TEXT NOT NULL,
    billing_period TEXT NOT NULL CHECK (billing_period IN ('monthly', 'annual')),
    status TEXT NOT NULL DEFAULT 'active',
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    auto_renew INTEGER NOT NULL DEFAULT 0 CHECK (auto_renew = 0),
    cancelled_at TEXT,
    transaction_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (plan_key) REFERENCES monetization_plans(plan_key),
    FOREIGN KEY (transaction_id) REFERENCES billing_transactions(id)
  );
  CREATE INDEX IF NOT EXISTS subscriptions_user_status
    ON subscriptions (user_id, status, ends_at);

  CREATE TABLE IF NOT EXISTS ad_campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    listing_id INTEGER NOT NULL,
    advertisement_type TEXT NOT NULL CHECK (advertisement_type IN ('property', 'business', 'professional_service')),
    status TEXT NOT NULL DEFAULT 'pending',
    starts_at TEXT,
    ends_at TEXT,
    transaction_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY (listing_id) REFERENCES listings(id) ON DELETE RESTRICT,
    FOREIGN KEY (transaction_id) REFERENCES billing_transactions(id)
  );
  CREATE INDEX IF NOT EXISTS ad_campaigns_listing_status
    ON ad_campaigns (listing_id, status, ends_at);
`);

const listingColumns = db.pragma('table_info(listings)');
if (!listingColumns.some((column) => column.name === 'is_sample')) {
  db.exec(`
    ALTER TABLE listings ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0;
    UPDATE listings SET is_sample = 1 WHERE owner_id IS NULL;
  `);
}
if (!listingColumns.some((column) => column.name === 'source_name')) {
  db.exec('ALTER TABLE listings ADD COLUMN source_name TEXT');
}
if (!listingColumns.some((column) => column.name === 'source_url')) {
  db.exec('ALTER TABLE listings ADD COLUMN source_url TEXT');
}
if (!listingColumns.some((column) => column.name === 'is_external')) {
  db.exec('ALTER TABLE listings ADD COLUMN is_external INTEGER NOT NULL DEFAULT 0');
}

const reportColumns = db.pragma('table_info(reports)');
if (!reportColumns.some((column) => column.name === 'listing_title')) {
  db.exec('ALTER TABLE reports ADD COLUMN listing_title TEXT');
}

const messageColumns = db.pragma('table_info(messages)');
if (!messageColumns.some((column) => column.name === 'sender_id')) {
  db.exec(`
    ALTER TABLE messages ADD COLUMN sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
  `);
}
if (!messageColumns.some((column) => column.name === 'status')) {
  db.exec(`
    ALTER TABLE messages ADD COLUMN status TEXT NOT NULL DEFAULT 'new';
  `);
}

const initializeAdminUser = () => {
  const bcrypt = require('bcryptjs');
  const email = (process.env.ADMIN_EMAIL || 'admin@propinet.global').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || 'Admin@1234';
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);

  if (!existing) {
    db.prepare(`
      INSERT INTO users (name, email, password_hash, role, is_admin)
      VALUES (?, ?, ?, ?, 1)
    `).run('System Administrator', email, bcrypt.hashSync(password, 12), 'administrator');
  }
};

const seedSampleListings = () => {
  const count = db.prepare('SELECT COUNT(*) AS total FROM listings').get().total;
  if (count > 0) return;

  const listings = [
    {
      title: 'Family home with room to grow',
      type: 'sale',
      property_type: 'House',
      location: 'Lekki Phase 1, Lagos',
      price: 285000000,
      description: 'Illustrative sample listing. A bright family home with a private garden, generous living areas and secure parking.',
      image_url: 'https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=900&q=80',
      contact_name: 'Sample property owner',
      contact_phone: '2348000000000',
      beds: 4,
      baths: 3,
      size: '4-bedroom detached',
      is_featured: 1,
      status: 'active',
      is_verified: 1
    },
    {
      title: 'Modern apartment near the city',
      type: 'sale',
      property_type: 'Apartment',
      location: 'Victoria Island, Lagos',
      price: 195000000,
      description: 'Illustrative sample listing. Contemporary apartment with open-plan living, a private balcony and secure parking.',
      image_url: 'https://images.unsplash.com/photo-1600210492486-724fe5c67fb0?auto=format&fit=crop&w=900&q=80',
      contact_name: 'Sample property owner',
      contact_phone: '2348000000000',
      beds: 3,
      baths: 3,
      size: '3-bedroom apartment',
      is_featured: 1,
      status: 'active',
      is_verified: 1
    },
    {
      title: 'Residential plot in a growing neighborhood',
      type: 'sale',
      property_type: 'Land',
      location: 'Epe, Lagos',
      price: 28000000,
      description: 'Illustrative sample listing. A level residential plot with road access in a developing part of Epe.',
      image_url: 'https://images.unsplash.com/photo-1500382017468-9049fed747ef?auto=format&fit=crop&w=900&q=80',
      contact_name: 'Sample property owner',
      contact_phone: '2348000000000',
      beds: null,
      baths: null,
      size: '600 sqm plot',
      status: 'active',
      is_verified: 1
    },
    {
      title: 'Furnished apartment, ready to move in',
      type: 'rent',
      property_type: 'Apartment',
      location: 'Ikeja GRA, Lagos',
      price: 6500000,
      description: 'Illustrative sample listing. Furnished two-bedroom apartment with a bright living area and secure parking.',
      image_url: 'https://images.unsplash.com/photo-1600566753086-00f18fb6b3ea?auto=format&fit=crop&w=900&q=80',
      contact_name: 'Sample property owner',
      contact_phone: '2348000000000',
      beds: 2,
      baths: 2,
      size: '2-bedroom apartment',
      is_featured: 1,
      status: 'active',
      is_verified: 1
    },
    {
      title: 'Architecture, planning and design',
      type: 'development',
      property_type: 'Professional service',
      location: 'Lagos · Available nationwide',
      price: 0,
      description: 'Illustrative sample listing. Architecture practice offering feasibility, planning and design services.',
      image_url: 'https://images.unsplash.com/photo-1487958449943-2429e8be8625?auto=format&fit=crop&w=900&q=80',
      contact_name: 'Sample professional',
      contact_phone: '2348000000000',
      status: 'active',
      is_verified: 1,
      is_featured: 1
    }
  ];

  const insert = db.prepare(`
    INSERT INTO listings (
      title, type, property_type, location, price, currency, description, image_url,
      contact_name, contact_phone, beds, baths, size, is_verified, status, is_featured, is_sample
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);

  for (const listing of listings) {
    insert.run(
      listing.title,
      listing.type,
      listing.property_type,
      listing.location,
      listing.price,
      'NGN',
      listing.description,
      listing.image_url,
      listing.contact_name,
      listing.contact_phone,
      listing.beds ?? null,
      listing.baths ?? null,
      listing.size ?? '',
      listing.is_verified ? 1 : 0,
      listing.status || 'pending',
      listing.is_featured ? 1 : 0
    );
  }
};

initializeAdminUser();
seedSampleListings();

module.exports = db;
