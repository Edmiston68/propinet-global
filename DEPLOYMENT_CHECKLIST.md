# PROPINET GLOBAL deployment checklist

This is a supplementary checklist. Follow the primary
[production deployment guide](./PRODUCTION-DEPLOYMENT-GUIDE.md) and its release
gates; this checklist alone is not deployment approval.

## Current status

**Not ready for production launch.** Local tests, isolated API workflows, SQLite
read/write behavior, the Netlify frontend build, and the Docker image were
checked. The custom domain, production API, durable production database, real
notification delivery, payment-provider flows, and real mobile/desktop browser
behavior remain unverified. See [INSPECTION_REPORT.md](./INSPECTION_REPORT.md).

## Hosting architecture

- Netlify publishes only the static frontend in `dist/`; it does not run
  `server.js` or persist the application database.
- Host the Express API separately on a supported Node.js or Docker service.
- The current production database is SQLite on a persistent disk, for one API
  instance. An async PostgreSQL adapter exists, but application startup
  rejects PostgreSQL until all database callers and migrations are integrated.

## Before deploying

1. Choose and provision a persistent Node/Docker host for the API.
2. Configure `api.propinetglobal.com` (or the actual API origin) and
   `propinetglobal.com`/`www.propinetglobal.com` DNS and HTTPS. These records
   and certificates have not been verified by this audit.
3. Configure the Netlify frontend build variable:

   ```text
   PUBLIC_API_BASE_URL=https://api.propinetglobal.com
   ```

   Use the real public API origin without a path or `/api` suffix. Netlify
   builds fail if this is missing or malformed.
4. Configure API-host variables in the host's secret manager, not in frontend
   build variables:

   ```text
   NODE_ENV=production
   PORT=3000
   JWT_SECRET=<unique random secret, at least 32 characters>
   ADMIN_EMAIL=<deliverable administrator email>
   ADMIN_PASSWORD=<unique password, 12-72 UTF-8 bytes>
   DATABASE_BACKEND=sqlite
   DATABASE_PATH=/app/data/propinet.db
   CORS_ORIGIN=https://propinetglobal.com,https://www.propinetglobal.com
   PUBLIC_SITE_URL=https://propinetglobal.com
   PAYMENTS_ENABLED=false
   PAYMENTS_COMPLIANCE_APPROVED=false
   PAYMENTS_VERIFICATION_TESTED=false
   ```

   `CORS_ORIGIN` must contain exact HTTPS frontend origins, separated by
   commas. Add the Netlify preview origin only if it should call this API.
   Configure `TRUST_PROXY` only for a known, trusted reverse proxy, using the
   supported hop-count or exact IP/CIDR syntax.
5. Configure valid `RESEND_API_KEY`, `EMAIL_FROM`, `TWILIO_ACCOUNT_SID`,
   `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` on the API host. Production
   startup currently requires both email and SMS configuration.
6. Mount durable storage at `/app/data` when using the supplied Dockerfile,
   keep a single API instance while using SQLite, and test SQLite-aware backups
   and restores. Do not configure `LOCAL_POSTGRES_*` for production.
7. Keep payments disabled until the selected Paystack or Stripe credentials,
   signed webhook endpoint, compliance approvals, supported currency setup,
   and end-to-end verification are complete. No real payment was initiated in
   this audit.

## Build and launch checks

- Supported Node versions are Node `22.23.2` or later Node 22 patches and Node
  `24.22.2` or later Node 24 patches, per `package.json`.
- Netlify uses Node `24.22.2` and publishes `dist/`.
- The Dockerfile builds on Node `24.22.2`, runs as the non-root `node` user,
  and expects durable storage for `/app/data`.
- Never copy local `.env` files or local SQLite data into a deployment.

After deploying, verify all of the following against the deployed services:

- The frontend, `https://<api-host>/api/health`, and
  `https://<api-host>/api/ready` are available over HTTPS.
- Registration, login, admin authorization, listing moderation, enquiries,
  investor workflows, service requests, and database persistence work.
- Email and SMS notifications reach controlled test recipients.
- Restore a backup in a non-production environment.
- Test the UI and console on current Android, iOS, tablet, and desktop browsers.
- Test Paystack/Stripe test mode and webhook reconciliation before considering
  enabling real payments.

Do not deploy, publish, or enable payment credentials without approval.
