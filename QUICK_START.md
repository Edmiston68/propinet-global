# PROPINET GLOBAL quick start

## Local preview

Install dependencies and run the local development server:

```sh
npm install
npm run dev
```

Open `http://localhost:3000`. This is a local preview, not a production
deployment. The development server binds to loopback.

## Verified locally

The following is a historical local verification snapshot, not a current
release or production-readiness result.

- The automated suite reported 137 tests: 134 passed, 0 failed, and 3 skipped
  because PostgreSQL test services were not configured locally.
- HTTP tests covered registration/login, admin authorization, international
  listing storage and retrieval, enquiries, investor groups, non-binding
  investment requests, cleaning requests, and disabled-payment behavior using
  a separate temporary SQLite database.
- The Netlify frontend build and local Docker image build passed.
- No real payment was initiated. No production service or live database was
  used.

The browser automation and physical mobile-device checks were not available in
the audit environment. Static responsive CSS and viewport configuration were
inspected, but they do not substitute for device testing.

## Production architecture

Netlify hosts the static frontend only. Deploy the Express API separately on a
Node/Docker host with durable storage. The production server currently uses
SQLite and supports one API instance on persistent local storage.
Authentication and rate limiting use a shared async SQLite connection in
local development or when SQLite is explicitly selected; feature routes still
use synchronous SQLite. PostgreSQL application startup remains disabled until
the remaining callers and schema lifecycle are integrated.

Configure `PUBLIC_API_BASE_URL` as a Netlify build variable pointing to the
actual HTTPS API origin. Configure exact comma-separated frontend origins in
the API host's `CORS_ORIGIN`. Keep database, authentication, email, SMS, and
payment secrets on the API host only. Production startup requires valid
administrator, email, and SMS configuration.

Do not enable payments until provider credentials, webhook verification,
currency handling, compliance approval, and test-mode checkout have all been
verified. See [DEPLOYMENT_CHECKLIST.md](./DEPLOYMENT_CHECKLIST.md) and
[INSPECTION_REPORT.md](./INSPECTION_REPORT.md) for remaining steps.
