const crypto = require('node:crypto');
const db = require('./db');

const WINDOW_MS = 15 * 60 * 1000;
const LIMITS = {
  registerPerIp: 10,
  loginPerIp: 30,
  failedLoginPerAccountAndIp: 5
};

const rateLimitTable = db.prepare(`
  INSERT INTO auth_rate_limits (bucket_key, attempts, window_started_at)
  VALUES (?, 1, ?)
  ON CONFLICT(bucket_key) DO UPDATE SET
    attempts = CASE
      WHEN auth_rate_limits.window_started_at <= excluded.window_started_at - ? THEN 1
      ELSE auth_rate_limits.attempts + 1
    END,
    window_started_at = CASE
      WHEN auth_rate_limits.window_started_at <= excluded.window_started_at - ? THEN excluded.window_started_at
      ELSE auth_rate_limits.window_started_at
    END
`);
const rateLimitCount = db.prepare('SELECT attempts FROM auth_rate_limits WHERE bucket_key = ?');
const removeRateLimit = db.prepare('DELETE FROM auth_rate_limits WHERE bucket_key = ?');
const cleanExpiredRateLimits = db.prepare(
  'DELETE FROM auth_rate_limits WHERE window_started_at <= ?'
);

const makeKey = (...parts) => crypto.createHash('sha256').update(parts.join('\0')).digest('hex');
let requestsSinceCleanup = 0;
const consume = (key, now = Date.now()) => {
  requestsSinceCleanup += 1;
  if (requestsSinceCleanup >= 100) {
    cleanExpiredRateLimits.run(now - WINDOW_MS);
    requestsSinceCleanup = 0;
  }
  rateLimitTable.run(key, now, WINDOW_MS, WINDOW_MS);
  return rateLimitCount.get(key).attempts;
};

const sendLimited = (res, limit) => {
  res.set('Retry-After', String(Math.ceil(WINDOW_MS / 1000)));
  return res.status(429).json({
    message: 'Too many authentication attempts. Please wait before trying again.',
    limit
  });
};

const createAuthRateLimits = () => ({
  register(req, res, next) {
    const key = makeKey('register', req.ip);
    if (consume(key) > LIMITS.registerPerIp) return sendLimited(res, LIMITS.registerPerIp);
    next();
  },

  login(req, res, next) {
    const ipKey = makeKey('login-ip', req.ip);
    if (consume(ipKey) > LIMITS.loginPerIp) return sendLimited(res, LIMITS.loginPerIp);

    const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 320);
    if (email) {
      const failedKey = makeKey('login-failed', req.ip, email);
      if ((rateLimitCount.get(failedKey)?.attempts || 0) >= LIMITS.failedLoginPerAccountAndIp) {
        return sendLimited(res, LIMITS.failedLoginPerAccountAndIp);
      }

      res.on('finish', () => {
        if (res.statusCode === 401) consume(failedKey);
        else if (res.statusCode === 200) removeRateLimit.run(failedKey);
      });
    }
    next();
  }
});

module.exports = { createAuthRateLimits };
