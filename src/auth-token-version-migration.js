const migrateSqliteAuthTokenVersion = (db) => {
  const columns = db.pragma('table_info(users)');
  if (!columns.some(column => column.name === 'auth_token_version')) {
    db.exec('ALTER TABLE users ADD COLUMN auth_token_version INTEGER NOT NULL DEFAULT 0');
  }
};

const migratePostgresAuthTokenVersion = (db) => {
  db.prepare(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS auth_token_version INTEGER NOT NULL DEFAULT 0
  `).run();
};

module.exports = {
  migrateSqliteAuthTokenVersion,
  migratePostgresAuthTokenVersion
};
