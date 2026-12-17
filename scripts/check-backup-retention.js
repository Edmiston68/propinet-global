#!/usr/bin/env node
const path = require('node:path');
const { planRetention } = require('./backup-retention');
const { runAdapter } = require('./transfer-encrypted-backup');

const checkRetention = async ({ backupDirectory, encryptedDirectory, alertCommand, now }) => {
  if (!path.isAbsolute(alertCommand || '')) throw new Error('An absolute alert command is required.');
  let plan;
  try {
    plan = await planRetention({ backupDirectory, encryptedDirectory, now });
  } catch (error) {
    try {
      await runAdapter(alertCommand, ['sqlite_retention_check_failed']);
    } catch (alertError) {
      throw new AggregateError([error, alertError], `Retention check failed (${error.message}); alert failed (${alertError.message}).`);
    }
    throw error;
  }
  const { daily, weekly, monthly } = plan.available;
  const complete = daily === 7 && weekly === 4 && monthly === 3;
  const event = complete ? 'sqlite_retention_recovery_unverified' : 'sqlite_retention_incomplete';
  const error = new Error(complete
    ? 'Local 7/4/3 periods are present, but remote availability and recoverability are unverified.'
    : `Retention incomplete: daily ${daily}/7, weekly ${weekly}/4, monthly ${monthly}/3.`);
  try {
    await runAdapter(alertCommand, [event]);
  } catch (alertError) {
    throw new AggregateError([error, alertError], `${error.message} Alert failed (${alertError.message}).`);
  }
  throw error;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 6 || args[0] !== '--backup-dir' || args[2] !== '--encrypted-dir' || args[4] !== '--alert-command') {
    console.error('Usage: node scripts/check-backup-retention.js --backup-dir <dir> --encrypted-dir <dir> --alert-command <absolute-path>');
    process.exitCode = 1;
  } else {
    checkRetention({ backupDirectory: args[1], encryptedDirectory: args[3], alertCommand: args[5] })
      .catch(error => {
        console.error(JSON.stringify({ event: 'sqlite_retention_unhealthy', error: error.message }));
        process.exitCode = 1;
      });
  }
}

module.exports = { checkRetention };
