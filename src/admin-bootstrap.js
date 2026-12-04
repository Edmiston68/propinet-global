const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { hashPasswordSync, comparePasswordSync } = require('./password-hash');

const DEFAULT_ADMIN_EMAIL = 'admin@propinet.global';
const DEFAULT_ADMIN_PASSWORD = 'Admin@1234';

const initializeAdminUser = (db, { email, password, production = false }) => {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const existing = db.prepare('SELECT id, password_hash, is_admin FROM users WHERE email = ?').get(normalizedEmail);
  if (existing && Number(existing.is_admin) !== 1) {
    throw new Error('Configured administrator email belongs to a non-administrator account. Refusing to grant administrator privileges.');
  }

  const defaultAdmin = production && normalizedEmail !== DEFAULT_ADMIN_EMAIL
    ? db.prepare('SELECT id, password_hash FROM users WHERE email = ? AND is_admin = 1').get(DEFAULT_ADMIN_EMAIL)
    : null;

  const shouldRotateExistingPassword = production
    && normalizedEmail === DEFAULT_ADMIN_EMAIL
    && existing
    && comparePasswordSync(DEFAULT_ADMIN_PASSWORD, existing.password_hash);
  const existingPasswordHash = shouldRotateExistingPassword
    ? hashPasswordSync(password)
    : existing?.password_hash;
  const newPasswordHash = existing ? null : hashPasswordSync(password);
  const shouldDemoteDefaultAdmin = defaultAdmin
    && comparePasswordSync(DEFAULT_ADMIN_PASSWORD, defaultAdmin.password_hash);
  const demotedPasswordHash = shouldDemoteDefaultAdmin
    ? bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 12)
    : null;

  db.transaction(() => {
    if (existing) {
      if (production) {
        db.prepare(`
          UPDATE users SET is_admin = 1, password_hash = ?,
            auth_token_version = auth_token_version + ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(existingPasswordHash, shouldRotateExistingPassword ? 1 : 0, existing.id);
      }
    } else {
      db.prepare(`
        INSERT INTO users (name, email, password_hash, role, is_admin)
        VALUES (?, ?, ?, ?, 1)
      `).run(
        'System Administrator',
        normalizedEmail,
        newPasswordHash,
        'administrator'
      );
    }

    if (shouldDemoteDefaultAdmin) {
      db.prepare(`
        UPDATE users SET is_admin = 0, password_hash = ?,
          auth_token_version = auth_token_version + 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(demotedPasswordHash, defaultAdmin.id);
    }
  })();
};

module.exports = { initializeAdminUser };
