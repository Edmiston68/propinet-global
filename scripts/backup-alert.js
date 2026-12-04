#!/usr/bin/env node
const events = new Set([
  'sqlite_backup_failed',
  'sqlite_database_check_failed',
  'sqlite_disk_space_low',
  'sqlite_disk_check_failed',
  'sqlite_backup_status_unhealthy'
]);

const sendBackupAlert = async (event, email, send) => {
  const recipient = String(email || '').trim();
  if (!events.has(event)) throw new Error('Unsupported recovery alert event.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new Error('A valid recovery alert email is required.');
  }
  const deliver = send || require('../src/notifications').sendUserEmailNotification;
  const result = await deliver({
    email: recipient,
    subject: 'PROPINET staging recovery alert',
    text: `Staging recovery monitoring reported ${event}. Investigate the staging service and backup status.`,
    sensitive: true
  });
  if (result.status !== 'sent') throw new Error('Recovery alert delivery failed or is not configured.');
};

if (require.main === module) {
  if (process.argv.length !== 3) {
    console.error('Expected one recovery alert event.');
    process.exitCode = 1;
  } else {
    sendBackupAlert(process.argv[2], process.env.BACKUP_ALERT_EMAIL).catch(error => {
      console.error(`Recovery alert failed: ${error.message}`);
      process.exitCode = 1;
    });
  }
}

module.exports = { sendBackupAlert };
