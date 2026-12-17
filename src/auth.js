const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { validateJwtSecretEnvironment } = require('./runtime-environment');
const authDatabase = require('./auth-database');
const asyncHandler = require('./async-handler');
const { hashPassword, comparePassword } = require('./password-hash');
const { getLaunchFeatures } = require('./launch-features');

const JWT_SECRET = validateJwtSecretEnvironment(process.env);
const JWT_TTL = '7d';
class AuthError extends Error {}
const ALLOWED_ROLES = new Set([
  'buyer',
  'seller',
  'landlord',
  'tenant',
  'investor',
  'developer',
  'builder',
  'engineer',
  'architect',
  'contractor',
  'mechanic',
  'technician',
  'cleaner',
  'agent'
]);

const db = require('./db');

const sanitizeUser = (user) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  role: user.role,
  isAdmin: Boolean(user.is_admin),
  createdAt: user.created_at,
  updatedAt: user.updated_at
});

const validateNewPassword = password => {
  if (typeof password !== 'string' || password.length < 8) {
    throw new AuthError('Password must be at least 8 characters long.');
  }
  if (Buffer.byteLength(password, 'utf8') > 1024) {
    throw new AuthError('Password must be at most 1024 UTF-8 bytes.');
  }
};

const signToken = (user) => jwt.sign(
  {
    sub: user.id,
    email: user.email,
    role: user.role,
    isAdmin: Boolean(user.is_admin),
    authTokenVersion: user.auth_token_version ?? 0
  },
  JWT_SECRET,
  { expiresIn: JWT_TTL }
);

const requireAdmin = (req, res, next) => {
  if (!req.user || !req.user.isAdmin) {
    return res.status(403).json({ message: 'Admin access required.' });
  }
  next();
};

const createAuth = (database = db, { deliverPasswordReset = async () => {
  console.error('Password reset delivery is not configured.');
} } = {}) => {
  const registerUser = async ({ name, email, password, role = 'buyer' }) => {
    const trimmedName = String(name || '').trim();
    const trimmedEmail = String(email || '').trim().toLowerCase();
    const trimmedRole = String(role || 'buyer').trim().toLowerCase();

    if (!trimmedName || !trimmedEmail || !password) {
      throw new AuthError('Name, email and password are required.');
    }

    validateNewPassword(password);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      throw new AuthError('A valid email is required.');
    }
    if (!ALLOWED_ROLES.has(trimmedRole)) {
      throw new AuthError('Choose a supported account role.');
    }

    const existing = await authDatabase.get(
      database,
      'SELECT id FROM users WHERE email = ?',
      [trimmedEmail]
    );
    if (existing) {
      throw new AuthError('A user with this email already exists.');
    }

    const passwordHash = await hashPassword(password);
    const insert = `
      INSERT INTO users (name, email, password_hash, role)
      VALUES (?, ?, ?, ?)
    `;
    let user;

    if (typeof database.query === 'function') {
      user = await database.transaction(async transaction => {
        await authDatabase.run(
          database,
          insert,
          [trimmedName, trimmedEmail, passwordHash, trimmedRole],
          transaction
        );
        return authDatabase.get(
          database,
          'SELECT * FROM users WHERE email = ?',
          [trimmedEmail],
          transaction
        );
      });
    } else {
      const result = database.prepare(insert).run(
        trimmedName,
        trimmedEmail,
        passwordHash,
        trimmedRole
      );
      user = database.prepare('SELECT * FROM users WHERE id = ?').get(result.lastInsertRowid);
    }
    return { user: sanitizeUser(user), token: signToken(user) };
  };

  const loginUser = async ({ email, password }) => {
    const trimmedEmail = String(email || '').trim().toLowerCase();

    if (!trimmedEmail || typeof password !== 'string' || !password) {
      throw new AuthError('Email and password are required.');
    }

    const user = await authDatabase.get(
      database,
      'SELECT * FROM users WHERE email = ?',
      [trimmedEmail]
    );
    if (!user) {
      throw new AuthError('Invalid email or password.');
    }

    const matches = await comparePassword(password, user.password_hash);
    if (!matches) {
      throw new AuthError('Invalid email or password.');
    }

    return { user: sanitizeUser(user), token: signToken(user) };
  };

  const changePassword = async (id, tokenVersion, { currentPassword, newPassword }) => {
    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw new AuthError('Current password is required.');
    }
    validateNewPassword(newPassword);
    const user = await authDatabase.get(database, `
      SELECT password_hash, auth_token_version FROM users WHERE id = ?
    `, [id]);
    if (!user || !await comparePassword(currentPassword, user.password_hash)) {
      throw new AuthError('Current password is incorrect.');
    }
    if (await comparePassword(newPassword, user.password_hash)) {
      throw new AuthError('New password must be different from the current password.');
    }
    const passwordHash = await hashPassword(newPassword);
    const result = await authDatabase.run(database, `
      UPDATE users SET password_hash = ?, auth_token_version = auth_token_version + 1,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND password_hash = ? AND auth_token_version = ?
    `, [passwordHash, id, user.password_hash, tokenVersion]);
    if ((result.changes ?? result.rowCount) !== 1) {
      throw new AuthError('Account credentials changed. Please log in and try again.');
    }
  };

  const requestPasswordReset = async ({ email } = {}) => {
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!normalizedEmail || normalizedEmail.length > 320) return;
    const user = await authDatabase.get(database, `
      SELECT id, email, auth_token_version FROM users WHERE email = ?
    `, [normalizedEmail]);
    if (!user) return;
    await authDatabase.run(database, 'DELETE FROM password_reset_tokens WHERE expires_at <= ?', [Date.now()]);
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const expiresAt = Date.now() + 30 * 60 * 1000;
    await authDatabase.run(database, `
      INSERT INTO password_reset_tokens (token_hash, user_id, auth_token_version, expires_at)
      VALUES (?, ?, ?, ?)
    `, [tokenHash, user.id, user.auth_token_version, expiresAt]);
    await deliverPasswordReset({ email: user.email, token, expiresAt });
  };

  const resetPassword = async ({ token, newPassword } = {}) => {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
      throw new AuthError('Invalid or expired reset token.');
    }
    validateNewPassword(newPassword);
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const passwordHash = await hashPassword(newPassword);
    const result = await authDatabase.run(database, `
      UPDATE users SET password_hash = ?, auth_token_version = auth_token_version + 1,
        updated_at = CURRENT_TIMESTAMP
      WHERE EXISTS (
        SELECT 1 FROM password_reset_tokens
        WHERE token_hash = ? AND user_id = users.id AND expires_at > ?
          AND auth_token_version = users.auth_token_version
      )
    `, [passwordHash, tokenHash, Date.now()]);
    if ((result.changes ?? result.rowCount) !== 1) {
      throw new AuthError('Invalid or expired reset token.');
    }
  };

  const getUserById = id => {
    const user = authDatabase.get(database, 'SELECT * FROM users WHERE id = ?', [id]);
    return user && typeof user.then === 'function'
      ? user.then(result => result ? sanitizeUser(result) : null)
      : user ? sanitizeUser(user) : null;
  };

  const revokeUserTokens = async id => authDatabase.run(database, `
    UPDATE users
    SET auth_token_version = auth_token_version + 1, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `, [id]);

  const requireAuth = asyncHandler(async (req, res, next) => {
    if (!getLaunchFeatures().authentication) {
      return res.status(503).json({
        message: 'Authentication is temporarily unavailable during production verification.',
        feature: 'authentication'
      });
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;

    if (!token) {
      return res.status(401).json({ message: 'Authentication required.' });
    }

    let payload;
    try {
      payload = jwt.verify(token, JWT_SECRET);
    } catch (error) {
      return res.status(401).json({ message: 'Invalid or expired token.' });
    }

    const userId = Number(payload.sub);
    if (!Number.isSafeInteger(userId) || userId < 1) {
      return res.status(401).json({ message: 'Invalid or expired token.' });
    }

    let user;
    try {
      user = await authDatabase.get(database, `
        SELECT id, email, role, is_admin, auth_token_version
        FROM users WHERE id = ?
      `, [userId]);
    } catch (error) {
      return next(error);
    }
    if (!user) {
      return res.status(401).json({ message: 'Account no longer exists. Please log in again.' });
    }

    const tokenVersion = payload.authTokenVersion === undefined ? 0 : payload.authTokenVersion;
    if (
      !Number.isSafeInteger(tokenVersion)
      || tokenVersion < 0
      || tokenVersion !== Number(user.auth_token_version)
    ) {
      return res.status(401).json({ message: 'Invalid or expired token.' });
    }

    req.user = {
      ...payload,
      sub: user.id,
      email: user.email,
      role: user.role,
      isAdmin: Boolean(user.is_admin)
    };
    return next();
  });

  return {
    registerUser,
    loginUser,
    changePassword,
    requestPasswordReset,
    resetPassword,
    getUserById,
    revokeUserTokens,
    requireAuth,
    requireAdmin,
    sanitizeUser,
    signToken
  };
};

module.exports = { ...createAuth(), AuthError, createAuth };
