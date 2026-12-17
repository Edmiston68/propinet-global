const EMAIL_PATTERN = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

const normalizeEmail = value => String(value || '').trim().toLowerCase();

const parseStagingEmailAllowlist = value => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('Staging email delivery requires STAGING_EMAIL_ALLOWLIST.');
  }
  const entries = value.split(',').map(entry => entry.trim());
  if (entries.some(entry => !entry || !EMAIL_PATTERN.test(entry))) {
    throw new Error('STAGING_EMAIL_ALLOWLIST must contain only comma-separated email addresses.');
  }
  const normalized = entries.map(normalizeEmail);
  if (new Set(normalized).size !== normalized.length) {
    throw new Error('STAGING_EMAIL_ALLOWLIST must not contain duplicate addresses.');
  }
  if (normalized.length !== 1) {
    throw new Error('STAGING_EMAIL_ALLOWLIST must contain exactly one approved staging recipient.');
  }
  return new Set(normalized);
};

module.exports = { normalizeEmail, parseStagingEmailAllowlist };
