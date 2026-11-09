const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { validateJwtSecretEnvironment } = require('./runtime-environment');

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

const hashPassword = (password) => bcrypt.hash(password, 12);

const comparePassword = (password, hash) => bcrypt.compare(password, hash);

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

const registerUser = async ({ name, email, password, role = 'buyer' }) => {
  const trimmedName = String(name || '').trim();
  const trimmedEmail = String(email || '').trim().toLowerCase();
  const trimmedRole = String(role || 'buyer').trim().toLowerCase();

  if (!trimmedName || !trimmedEmail || !password) {
    throw new AuthError('Name, email and password are required.');
  }

  if (typeof password !== 'string' || password.length < 8) {
    throw new AuthError('Password must be at least 8 characters long.');
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    throw new AuthError('A valid email is required.');
  }
  if (!ALLOWED_ROLES.has(trimmedRole)) {
    throw new AuthError('Choose a supported account role.');
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(trimmedEmail);
  if (existing) {
    throw new AuthError('A user with this email already exists.');
  }

  const passwordHash = await hashPassword(password);
  const insert = db.prepare(`
    INSERT INTO users (name, email, password_hash, role)
    VALUES (?, ?, ?, ?)
  `);

  const result = insert.run(trimmedName, trimmedEmail, passwordHash, trimmedRole);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(result.lastInsertRowid);
  return { user: sanitizeUser(user), token: signToken(user) };
};

const loginUser = async ({ email, password }) => {
  const trimmedEmail = String(email || '').trim().toLowerCase();

  if (!trimmedEmail || typeof password !== 'string' || !password) {
    throw new AuthError('Email and password are required.');
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(trimmedEmail);
  if (!user) {
    throw new AuthError('Invalid email or password.');
  }

  const matches = await comparePassword(password, user.password_hash);
  if (!matches) {
    throw new AuthError('Invalid email or password.');
  }

  return { user: sanitizeUser(user), token: signToken(user) };
};

const getUserById = (id) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return user ? sanitizeUser(user) : null;
};

const requireAuth = (req, res, next) => {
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

  const user = db.prepare(`
    SELECT id, email, role, is_admin, auth_token_version
    FROM users WHERE id = ?
  `).get(userId);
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
  next();
};

const requireAdmin = (req, res, next) => {
  if (!req.user || !req.user.isAdmin) {
    return res.status(403).json({ message: 'Admin access required.' });
  }
  next();
};

module.exports = {
  registerUser,
  loginUser,
  AuthError,
  getUserById,
  requireAuth,
  requireAdmin,
  sanitizeUser,
  signToken
};
