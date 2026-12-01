const crypto = require('node:crypto');
const authDatabase = require('./auth-database');
const asyncHandler = require('./async-handler');
const db = require('./db');

const WINDOW_MS = 15 * 60 * 1000;
const LIMITS = {
  registerPerIp: 10,
  loginPerIp: 30,
  failedLoginPerAccountAndIp: 5,
  resetRequestPerIp: 10,
  resetRequestPerAccountAndIp: 3,
  resetAttemptPerIp: 10
};

const rateLimitTable = `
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
`;
const rateLimitCount = 'SELECT attempts FROM auth_rate_limits WHERE bucket_key = ?';
const removeRateLimit = 'DELETE FROM auth_rate_limits WHERE bucket_key = ?';
const cleanExpiredRateLimits = 'DELETE FROM auth_rate_limits WHERE window_started_at <= ?';

const makeKey = (...parts) => crypto.createHash('sha256').update(parts.join('\0')).digest('hex');
const createAuthRateLimits = (database = db) => {
  let requestsSinceCleanup = 0;
  const consume = async (key, now = Date.now()) => {
    requestsSinceCleanup += 1;
    if (requestsSinceCleanup >= 100) {
      await authDatabase.run(database, cleanExpiredRateLimits, [now - WINDOW_MS]);
      requestsSinceCleanup = 0;
    }
    await authDatabase.run(database, rateLimitTable, [key, now, WINDOW_MS, WINDOW_MS]);
    return (await authDatabase.get(database, rateLimitCount, [key])).attempts;
  };

  const sendLimited = (res, limit) => {
    res.set('Retry-After', String(Math.ceil(WINDOW_MS / 1000)));
    return res.status(429).json({
      message: 'Too many authentication attempts. Please wait before trying again.',
      limit
    });
  };

  const middleware = handler => asyncHandler((req, res, next) => {
    return Promise.resolve()
      .then(() => handler(req, res, next))
      .then(shouldContinue => {
        if (shouldContinue) next();
      });
  });

  const recordLoginResult = operation => asyncHandler.track(operation).catch(error => {
    console.error(
      'Authentication rate-limit persistence failed.',
      error?.code || error?.name || 'Unknown error'
    );
  });

  return {
    register: middleware(async (req, res) => {
      const key = makeKey('register', req.ip);
      if (await consume(key) > LIMITS.registerPerIp) {
        sendLimited(res, LIMITS.registerPerIp);
        return false;
      }
      return true;
    }),

    resetRequest: middleware(async (req, res) => {
      if (await consume(makeKey('reset-request-ip', req.ip)) > LIMITS.resetRequestPerIp) {
        sendLimited(res, LIMITS.resetRequestPerIp);
        return false;
      }
      const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 320);
      if (await consume(makeKey('reset-request-account-ip', req.ip, email)) > LIMITS.resetRequestPerAccountAndIp) {
        sendLimited(res, LIMITS.resetRequestPerAccountAndIp);
        return false;
      }
      return true;
    }),

    resetAttempt: middleware(async (req, res) => {
      if (await consume(makeKey('reset-attempt-ip', req.ip)) > LIMITS.resetAttemptPerIp) {
        sendLimited(res, LIMITS.resetAttemptPerIp);
        return false;
      }
      return true;
    }),

    login: middleware(async (req, res) => {
      const ipKey = makeKey('login-ip', req.ip);
      if (await consume(ipKey) > LIMITS.loginPerIp) {
        sendLimited(res, LIMITS.loginPerIp);
        return false;
      }

      const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 320);
      if (email) {
        const failedKey = makeKey('login-failed', req.ip, email);
        const failures = await authDatabase.get(database, rateLimitCount, [failedKey]);
        if ((failures?.attempts || 0) >= LIMITS.failedLoginPerAccountAndIp) {
          sendLimited(res, LIMITS.failedLoginPerAccountAndIp);
          return false;
        }

        res.on('finish', () => (
          res.statusCode === 401
            ? recordLoginResult(() => consume(failedKey))
            : res.statusCode === 200
              ? recordLoginResult(() => authDatabase.run(database, removeRateLimit, [failedKey]))
              : undefined
        ));
      }
      return true;
    })
  };
};

module.exports = { createAuthRateLimits };
