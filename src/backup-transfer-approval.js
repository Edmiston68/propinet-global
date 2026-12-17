const assertBackupTransferApproved = (environment = process.env) => {
  if (environment.STAGING_BACKUP_R2_WRITE_APPROVED !== 'true') {
    throw new Error(
      'External R2 backup transfer requires STAGING_BACKUP_R2_WRITE_APPROVED=true.'
    );
  }
};

module.exports = { assertBackupTransferApproved };
