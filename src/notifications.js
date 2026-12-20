const { isProductionEnvironment } = require('./runtime-environment');
const {
  normalizeEmail, parseStagingEmailAllowlist, stagingEmailProviderErrors,
  assertStagingEmailRuntime, STAGING_SERVICE_ID, STAGING_SERVICE_NAME, STAGING_BRANCH
} = require('./staging-email-isolation');

const PLACEHOLDER_PATTERN = /^(?:replace-with|your[-_])|your[-_](?:domain|verified)|example\.com/i;

const readValue = (name) => String(process.env[name] || '').trim();
const configuredValue = (value) => Boolean(value) && !PLACEHOLDER_PATTERN.test(value);

const stagingEmailOnly = () => {
  const value = readValue('STAGING_EMAIL_ONLY');
  if (process.env.RENDER_SERVICE_ID === STAGING_SERVICE_ID
    || process.env.RENDER_SERVICE_NAME === STAGING_SERVICE_NAME
    || process.env.RENDER_GIT_BRANCH === STAGING_BRANCH || value === 'true') {
    assertStagingEmailRuntime(process.env);
  }
  if (!value || value === 'false') return false;
  if (value !== 'true' || [
    'AUTHENTICATION_ENABLED', 'MARKETPLACE_ENABLED', 'ENQUIRIES_ENABLED', 'PAYMENTS_ENABLED'
  ].some(name => readValue(name) !== 'false')) {
    throw new Error('STAGING_EMAIL_ONLY requires all customer and payment features explicitly disabled.');
  }
  return true;
};

const normalizePhoneNumber = (value) => {
  let number = String(value || '').trim().replace(/[\s().-]/g, '');
  if (/^0\d{10}$/.test(number)) number = `+234${number.slice(1)}`;
  else if (/^234\d{10}$/.test(number)) number = `+${number}`;
  else if (/^\d{8,15}$/.test(number)) number = `+${number}`;

  return /^\+[1-9]\d{7,14}$/.test(number) ? number : null;
};

const getNotificationConfig = () => {
  const emailFrom = readValue('EMAIL_FROM');
  const resendApiKey = readValue('RESEND_API_KEY');
  const twilioAccountSid = readValue('TWILIO_ACCOUNT_SID');
  const twilioAuthToken = readValue('TWILIO_AUTH_TOKEN');
  const twilioFromNumber = normalizePhoneNumber(readValue('TWILIO_FROM_NUMBER'));

  return {
    emailConfigured: configuredValue(emailFrom) && configuredValue(resendApiKey),
    smsConfigured: !stagingEmailOnly() && configuredValue(twilioAccountSid)
      && configuredValue(twilioAuthToken)
      && Boolean(twilioFromNumber),
    emailFrom,
    resendApiKey,
    twilioAccountSid,
    twilioAuthToken,
    twilioFromNumber
  };
};

const validateProductionConfig = () => {
  if (!isProductionEnvironment(process.env)) return;

  const config = getNotificationConfig();
  const emailOnly = stagingEmailOnly();
  const missing = [];
  if (!configuredValue(readValue('ADMIN_EMAIL'))) missing.push('a deliverable ADMIN_EMAIL address');
  if (!config.emailConfigured) missing.push('RESEND_API_KEY and EMAIL_FROM');
  if (emailOnly && readValue('STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED') !== 'true') {
    missing.push('STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED=true after staging Resend scope review');
  }
  if (emailOnly) {
    missing.push(...stagingEmailProviderErrors(process.env));
    try {
      const allowlist = parseStagingEmailAllowlist(process.env.STAGING_EMAIL_ALLOWLIST);
      if (!allowlist.has(normalizeEmail(readValue('ADMIN_EMAIL')))) {
        missing.push('ADMIN_EMAIL in STAGING_EMAIL_ALLOWLIST');
      }
    } catch {
      missing.push('STAGING_EMAIL_ALLOWLIST containing only approved staging email addresses');
    }
  }
  if (!emailOnly && !config.smsConfigured) {
    missing.push('TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER');
  }
  if (missing.length) {
    throw new Error(`Production requires notification configuration: ${missing.join('; ')}.`);
  }
};

validateProductionConfig();

const disabledResult = (channel) => ({
  channel,
  status: 'disabled',
  reason: 'provider_not_configured'
});

const skippedResult = (channel, reason) => ({ channel, status: 'skipped', reason });

const deliverEmail = async ({ to, subject, text, sensitive = false }) => {
  const config = getNotificationConfig();
  if (!config.emailConfigured) return disabledResult('email');
  if (!to.length) return skippedResult('email', 'no_recipient');
  if (stagingEmailOnly()) {
    const errors = stagingEmailProviderErrors(process.env);
    if (errors.length) throw new Error(`Staging email isolation failed: ${errors.join('; ')}.`);
    if (readValue('STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED') !== 'true') {
      return skippedResult('email', 'isolation_not_approved');
    }
    let allowlist;
    try {
      allowlist = parseStagingEmailAllowlist(process.env.STAGING_EMAIL_ALLOWLIST);
    } catch {
      return skippedResult('email', 'recipient_restrictions_not_configured');
    }
    if (to.some(recipient => !allowlist.has(normalizeEmail(recipient)))) {
      return skippedResult('email', 'recipient_not_allowed');
    }
  }

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.resendApiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ from: config.emailFrom, to, subject, text }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });

    if (!response.ok) throw new Error(`Resend returned HTTP ${response.status}.`);
    return { channel: 'email', status: 'sent' };
  } catch (error) {
    console.error('Email notification delivery failed.', sensitive ? 'Provider request failed.' : error.message);
    return { channel: 'email', status: 'failed', reason: 'provider_request_failed' };
  }
};

const deliverSms = async ({ to, text }) => {
  const config = getNotificationConfig();
  if (!config.smsConfigured) return disabledResult('sms');

  const recipient = normalizePhoneNumber(to);
  if (!recipient) return skippedResult('sms', 'invalid_recipient');

  try {
    const form = new URLSearchParams({
      From: config.twilioFromNumber,
      To: recipient,
      Body: text
    });
    const credentials = Buffer.from(
      `${config.twilioAccountSid}:${config.twilioAuthToken}`
    ).toString('base64');
    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.twilioAccountSid)}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${credentials}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: form,
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      }
    );

    if (!response.ok) throw new Error(`Twilio returned HTTP ${response.status}.`);
    return { channel: 'sms', status: 'sent' };
  } catch (error) {
    console.error('SMS notification delivery failed.', error.message);
    return { channel: 'sms', status: 'failed', reason: 'provider_request_failed' };
  }
};

const sendEnquiryNotifications = async ({ listing, ownerEmail, sender, message }) => {
  if (listing.is_sample) {
    return [
      skippedResult('email', 'sample_listing'),
      skippedResult('sms', 'sample_listing')
    ];
  }

  const ownerRecipient = String(ownerEmail || '').trim();
  const senderRecipient = String(sender.email || '').trim();
  const emailText = [
    `A new enquiry was submitted for "${listing.title}" in ${listing.location}.`,
    '',
    `From: ${sender.name} <${sender.email}>`,
    '',
    message
  ].join('\n');
  const smsText = `New Propinet enquiry for "${listing.title}". Sign in to your account to review it.`;
  const emailNotifications = [];

  if (ownerRecipient) {
    emailNotifications.push(deliverEmail({
      to: [ownerRecipient],
      subject: `New enquiry about ${listing.title}`,
      text: emailText
    }));
  }
  if (senderRecipient && senderRecipient.toLowerCase() !== ownerRecipient.toLowerCase()) {
    emailNotifications.push(deliverEmail({
      to: [senderRecipient],
      subject: `Your enquiry about ${listing.title} was received`,
      text: `Your enquiry about "${listing.title}" in ${listing.location} was saved and sent to the listing contact.\n\nYour message:\n${message}`
    }));
  }
  if (!emailNotifications.length) {
    emailNotifications.push(deliverEmail({ to: [], subject: '', text: '' }));
  }

  return Promise.all([
    ...emailNotifications,
    deliverSms({ to: listing.contact_phone, text: smsText })
  ]);
};

const sendAdminEmailNotification = async ({ subject, text }) => {
  const recipient = readValue('ADMIN_EMAIL');
  return deliverEmail({
    to: configuredValue(recipient) ? [recipient] : [],
    subject,
    text
  });
};

const sendUserEmailNotification = async ({ email, subject, text, sensitive = false }) => deliverEmail({
  to: String(email || '').trim() ? [String(email).trim()] : [],
  subject,
  text,
  sensitive
});

const sendPasswordResetEmail = async ({ email, token }) => {
  if (!getNotificationConfig().emailConfigured) return disabledResult('email');
  let url;
  try {
    url = new URL(readValue('PUBLIC_SITE_URL'));
  } catch {
    console.error('Password reset delivery requires a valid PUBLIC_SITE_URL.');
    return skippedResult('email', 'site_url_not_configured');
  }
  const localHttp = !isProductionEnvironment(process.env)
    && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !localHttp) || url.username || url.password
    || url.pathname !== '/' || url.search || url.hash) {
    console.error('Password reset delivery requires a valid PUBLIC_SITE_URL origin.');
    return skippedResult('email', 'site_url_not_configured');
  }
  if (!/^[a-f0-9]{64}$/.test(token)) throw new TypeError('Invalid password reset token.');
  const link = `${url.origin}/#reset=${token}`;
  return deliverEmail({
    to: [email],
    subject: 'Reset your PROPINET GLOBAL password',
    text: `To reset your password, open this link within 30 minutes:\n\n${link}\n\nIf you did not request this, you can ignore this message.`,
    sensitive: true
  });
};

const notificationSummary = (successMessage, notifications) => {
  const issues = notifications.filter((notification) => notification.status !== 'sent');
  if (!issues.length) return successMessage;

  const descriptions = issues.map(({ channel, status }) => {
    const label = channel === 'sms' ? 'SMS' : 'Email';
    const state = status === 'disabled'
      ? 'not configured'
      : status === 'skipped' ? 'skipped' : 'delivery failed';
    return `${label} notification ${state}`;
  });
  return `${successMessage} ${[...new Set(descriptions)].join('; ')}.`;
};

const logNotificationConfiguration = () => {
  const config = getNotificationConfig();
  if (!config.emailConfigured) {
    console.warn('Email notifications are disabled; configure RESEND_API_KEY and EMAIL_FROM.');
  }
  if (!config.smsConfigured) {
    console.warn(stagingEmailOnly()
      ? 'SMS notifications are disabled in staging email-only mode.'
      : 'SMS notifications are disabled; configure TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM_NUMBER.');
  }
};

const getNotificationStatus = () => {
  const config = getNotificationConfig();
  return {
    emailConfigured: config.emailConfigured,
    smsConfigured: config.smsConfigured
  };
};

module.exports = {
  getNotificationStatus,
  logNotificationConfiguration,
  normalizePhoneNumber,
  notificationSummary,
  sendAdminEmailNotification,
  sendEnquiryNotifications,
  sendPasswordResetEmail,
  sendUserEmailNotification
};
