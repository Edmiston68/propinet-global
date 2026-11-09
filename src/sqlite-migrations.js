const { migrateSqliteAuthTokenVersion } = require('./auth-token-version-migration');

const hasColumn = (db, table, column) => db.pragma(`table_info(${table})`)
  .some(definition => definition.name === column);

const migrateSqliteSchema = (db) => {
  const migrate = db.transaction(() => {
    migrateSqliteAuthTokenVersion(db);

    if (!hasColumn(db, 'cleaning_service_requests', 'completed_at')) {
      db.exec('ALTER TABLE cleaning_service_requests ADD COLUMN completed_at TEXT');
    }

    if (!hasColumn(db, 'listings', 'country_code')) {
      db.exec('ALTER TABLE listings ADD COLUMN country_code TEXT');
    }
    if (!hasColumn(db, 'listings', 'is_sample')) {
      if (db.prepare('SELECT 1 FROM listings LIMIT 1').get()) {
        throw new Error(
          'SQLite migration requires operator review: existing listings have no is_sample column. '
          + 'Back up the database and establish each listing classification before retrying.'
        );
      }
      db.exec('ALTER TABLE listings ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0');
    }
    if (!hasColumn(db, 'listings', 'source_name')) {
      db.exec('ALTER TABLE listings ADD COLUMN source_name TEXT');
    }
    if (!hasColumn(db, 'listings', 'source_url')) {
      db.exec('ALTER TABLE listings ADD COLUMN source_url TEXT');
    }
    if (!hasColumn(db, 'listings', 'is_external')) {
      db.exec('ALTER TABLE listings ADD COLUMN is_external INTEGER NOT NULL DEFAULT 0');
    }
    db.exec(`
      UPDATE listings SET country_code = 'NG'
      WHERE country_code IS NULL AND currency = 'NGN'
    `);
    if (!hasColumn(db, 'reports', 'listing_title')) {
      db.exec('ALTER TABLE reports ADD COLUMN listing_title TEXT');
    }
    if (!hasColumn(db, 'reports', 'status')) {
      db.exec("ALTER TABLE reports ADD COLUMN status TEXT NOT NULL DEFAULT 'new'");
    }
    if (!hasColumn(db, 'reports', 'reviewed_by')) {
      db.exec('ALTER TABLE reports ADD COLUMN reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL');
    }
    if (!hasColumn(db, 'reports', 'reviewed_at')) {
      db.exec('ALTER TABLE reports ADD COLUMN reviewed_at TEXT');
    }
    if (!hasColumn(db, 'reports', 'review_notes')) {
      db.exec("ALTER TABLE reports ADD COLUMN review_notes TEXT NOT NULL DEFAULT ''");
    }
    if (!hasColumn(db, 'reports', 'resolved_at')) {
      db.exec('ALTER TABLE reports ADD COLUMN resolved_at TEXT');
    }
    if (!hasColumn(db, 'reports', 'resolution_notes')) {
      db.exec("ALTER TABLE reports ADD COLUMN resolution_notes TEXT NOT NULL DEFAULT ''");
    }
    if (!hasColumn(db, 'reports', 'updated_at')) {
      db.exec('ALTER TABLE reports ADD COLUMN updated_at TEXT');
    }
    db.exec('UPDATE reports SET updated_at = created_at WHERE updated_at IS NULL');
    db.exec('CREATE INDEX IF NOT EXISTS reports_status_created ON reports (status, created_at)');

    if (!hasColumn(db, 'messages', 'sender_id')) {
      db.exec(`
        ALTER TABLE messages ADD COLUMN sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL
      `);
    }
    if (!hasColumn(db, 'messages', 'status')) {
      db.exec(`
        ALTER TABLE messages ADD COLUMN status TEXT NOT NULL DEFAULT 'new'
      `);
    }
  });

  migrate();
};

module.exports = migrateSqliteSchema;
