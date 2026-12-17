FROM node:24.22.2-bookworm-slim AS dependencies
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm ci --omit=dev

FROM node:24.22.2-bookworm-slim
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends age \
    && rm -rf /var/lib/apt/lists/*
COPY --from=dependencies /app/node_modules ./node_modules
COPY --chown=node:node package.json package-lock.json server.js index.html app.js styles.css currency-data.js phone-data.js ./
COPY --chown=node:node src/admin-bootstrap.js src/async-database.js src/async-handler.js src/auth-database.js src/auth-rate-limit.js src/auth-token-version-migration.js src/auth.js src/backup-transfer-approval.js src/billing-period.js src/business.js src/database-contract.js src/database-errors.js src/db.js src/launch-features.js src/monetization.js src/notifications.js src/origins.js src/password-hash.js src/payments.js src/postgres-database.js src/postgres-local-db.js src/postgres-local-worker.js src/runtime-environment.js src/security-headers.js src/sqlite-async-database.js src/sqlite-async-worker.js src/sqlite-instance-lock.js src/sqlite-migrations.js src/staging-email-isolation.js ./src/
COPY --chown=node:node src/sqlite-mount-check.js ./src/
COPY --chown=node:node scripts/backup-sqlite.js scripts/restore-sqlite.js scripts/export-sqlite.js scripts/restore-encrypted-sqlite.js scripts/rehearse-encrypted-sqlite.js scripts/prune-sqlite-backups.js scripts/check-sqlite-backup.js scripts/check-recovery-health.js scripts/run-sqlite-backup.js scripts/transfer-encrypted-backup.js scripts/schedule-sqlite-backup.js scripts/sqlite-backup-status.js scripts/sqlite-maintenance.js ./scripts/
COPY --chown=node:node scripts/backup-alert.js scripts/check-backup-freshness.js scripts/transfer-r2-backup.js ./scripts/
COPY --chown=node:node scripts/backup-retention.js scripts/check-backup-retention.js scripts/verify-remote-retention.js ./scripts/
RUN chmod 755 scripts/backup-alert.js scripts/transfer-r2-backup.js \
    && mkdir -p /app/data && chown node:node /app/data
ENV DATABASE_PATH=/app/data/propinet.db
ENV DATABASE_BACKEND=sqlite
ENV NODE_ENV=production
EXPOSE 3000
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/ready').then((r) => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"
USER node
CMD ["node", "server.js"]
