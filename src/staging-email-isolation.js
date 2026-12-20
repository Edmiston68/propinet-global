const { createHash } = require('node:crypto');

const EMAIL_PATTERN = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const APPROVED_STAGING_RESEND_KEY_SHA256 = Object.freeze([]);
const STAGING_SERVICE_ID = 'srv-dcbn944ipgvc73fjjv1g';
const STAGING_BRANCH = 'release/staging-2026-12-01';
const STAGING_SERVICE_NAME = 'propinet-global-staging-1208';
const STAGING_SENDER_DOMAIN = 'mail.staging.propinetglobal.com';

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

const stagingEmailProviderErrors = (environment, approvedKeyHashes = APPROVED_STAGING_RESEND_KEY_SHA256) => {
  const errors = [];
  const key = String(environment.RESEND_API_KEY || '');
  if (!/^re_[A-Za-z0-9_-]+$/.test(key)
    || !approvedKeyHashes.includes(createHash('sha256').update(key).digest('hex'))) {
    errors.push('RESEND_API_KEY must match an independently reviewed staging-only key');
  }
  const sender = String(environment.EMAIL_FROM || '').trim();
  const match = /^(?:[^<>\r\n]+ <)?([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+)@([a-zA-Z0-9.-]+)>?$/.exec(sender);
  if (!match || match[2].toLowerCase() !== STAGING_SENDER_DOMAIN
    || (sender.includes('<') !== sender.endsWith('>'))) {
    errors.push('EMAIL_FROM must use the exact staging sender domain');
  }
  return errors;
};

const assertStagingEmailRuntime = environment => {
  if (environment.RENDER !== 'true' || environment.RENDER_SERVICE_ID !== STAGING_SERVICE_ID
    || environment.RENDER_GIT_BRANCH !== STAGING_BRANCH || environment.STAGING_EMAIL_ONLY !== 'true') {
    throw new Error('Staging email requires the approved Render service, branch and email-only mode.');
  }
};

module.exports = {
  normalizeEmail, parseStagingEmailAllowlist, stagingEmailProviderErrors,
  assertStagingEmailRuntime, STAGING_SERVICE_ID, STAGING_SERVICE_NAME, STAGING_BRANCH
};
