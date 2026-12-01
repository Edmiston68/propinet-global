# PROPINET GLOBAL production environment variables

Use the deployment platform's secret manager for backend values. Never commit
real values, place backend credentials in Netlify frontend build variables,
or expose them in browser responses, logs, screenshots, or issue reports.
`.env.example` contains placeholders, not deployable credentials.

## Netlify frontend build

| Variable | Required | Secret? | Purpose |
|---|---|---|---|
| `PUBLIC_API_BASE_URL` | Yes for Netlify build | **No; public by design** | HTTPS origin of the separate Express API, e.g. `https://api.propinetglobal.com`. It must be an origin only, without `/api`, query, fragment, or user information. The build fails for missing/invalid values when configured for Netlify. |

Set `NODE_VERSION=24.22.2` as in `netlify.toml`, or retain the repository's
configuration. Do not set any API, database, administrator, email, SMS, JWT,
or payment secrets in Netlify's frontend build context. Deploy previews must
not inherit production-only values.

## Express API host

The service uses the Node version pinned by its deployment runtime/Dockerfile
(`24.22.2` in the checked-in Dockerfile). Configure only the API variables
below in the backend host's environment/secret settings. The current backend
uses SQLite; there is no production `DATABASE_URL` setting.

| Variable | Required in production | Secret? | Configuration notes |
|---|---|---|---|
| `NODE_ENV` | Yes | No | Set to `production`; `npm start` also sets this. |
| `PORT` | Host-provided | No | Use the port injected by the platform. The application defaults to `3000`; do not assume the provider uses that port. |
| `JWT_SECRET` | Yes | **Yes** | Unique random value with at least 32 characters. Do not reuse between production, staging, or development. Rotate with a planned invalidation/re-authentication procedure. |
| `ADMIN_EMAIL` | Yes | Sensitive operational value | Valid, deliverable administrator address. Admin bootstrap must not be used as a substitute for controlled account administration. |
| `ADMIN_PASSWORD` | Yes for bootstrap validation | **Yes** | Unique, non-placeholder, at least 12 characters and at most 72 UTF-8 bytes. Store as a secret; do not copy it into tickets or logs. |
| `CORS_ORIGIN` | Yes | No | Exact HTTPS origins allowed to call the API, comma-separated. Use production origins only in production. |
| `TRUST_PROXY` | Only if needed | No | Leave empty unless the API sits behind a known trusted proxy. Use only a verified supported hop count or explicit trusted IP/CIDR list. Never trust arbitrary forwarded headers. |
| `DATABASE_BACKEND` | Yes | No | Set to `sqlite` for the supported interim production backend. Application startup rejects `postgres`. |
| `DATABASE_PATH` | Yes for a persistent SQLite deployment | No | Set to the mounted durable volume path, e.g. `/app/data/propinet.db`. The app currently uses SQLite and must run as one instance. This does not select PostgreSQL. |
| `AUTHENTICATION_ENABLED` | Yes | No | Keep `false` during initial verification; set `true` only after deployed authentication, session, password-reset and administrator checks pass. |
| `MARKETPLACE_ENABLED` | Yes | No | Keep `false` during initial verification; set `true` only after deployed listing, moderation, saved-item and reporting checks pass. |
| `ENQUIRIES_ENABLED` | Yes | No | Keep `false` during initial verification; set `true` only after deployed enquiry ownership and notification checks pass. |
| `PUBLIC_SITE_URL` | Required for password-reset links; also required if checkout is enabled | No | Trusted HTTPS frontend origin only, e.g. `https://propinetglobal.com`; no path, query, or fragment. Configure it when email password reset is enabled even though payments remain disabled. |

### Notifications (required by current production startup)

The current notification configuration validates **both** email and SMS
credentials at production startup:

| Variable | Secret? | Purpose |
|---|---|---|
| `RESEND_API_KEY` | **Yes** | Resend API credential. |
| `EMAIL_FROM` | No, but operationally controlled | Sender identity on a domain verified with the email provider. |
| `TWILIO_ACCOUNT_SID` | Sensitive | Twilio account identifier. Keep in the API host's secret store. |
| `TWILIO_AUTH_TOKEN` | **Yes** | Twilio authentication credential. |
| `TWILIO_FROM_NUMBER` | Sensitive | Authorized sender number in E.164 form. |

Use provider-approved sender identities and test recipients in staging. If a
channel is intentionally not provisioned, the current startup validator must
be reviewed and changed separately; do not silently omit variables or bypass
the validation.

This is a startup requirement of the current code, not evidence that the
provider accounts or senders are verified. Configure controlled staging
accounts first and budget for message usage.

## Payments (keep disabled until approved and sandbox-verified)

| Variable | Required when enabling | Secret? | Notes |
|---|---|---|---|
| `BILLING_PROVIDER` | Yes | No | Supported values are `paystack` or `stripe`; choose per environment. |
| `PAYMENTS_ENABLED` | Explicitly controlled | No | Keep `false` until all gates below are satisfied. |
| `PAYMENTS_COMPLIANCE_APPROVED` | Explicitly controlled | No | Set `true` only after a documented compliance approval. |
| `PAYMENTS_VERIFICATION_TESTED` | Explicitly controlled | No | Set `true` only after sandbox verification and webhook/reconciliation review are recorded. |
| `PAYSTACK_SECRET_KEY` | Paystack | **Yes** | Use only the appropriate environment's key; use sandbox credentials in staging. |
| `PAYSTACK_WEBHOOK_SECRET` | Paystack recommended | **Yes** | Configure and verify the webhook signing secret; never expose it to the browser. |
| `STRIPE_SECRET_KEY` | Stripe | **Yes** | Use test keys in staging and live keys only in approved production secrets. |
| `STRIPE_WEBHOOK_SECRET` | Stripe | **Yes** | Webhook signing secret for the exact environment and endpoint. |
| `INVESTMENT_FEES_COMPLIANCE_APPROVED` | If applicable | No | Leave `false` unless the related fee flow has received the required compliance review. |

Do not share keys between providers or environments. Provider dashboards,
webhook delivery, ownership, compliance, and live credentials were not
independently verified during this repository preparation.

## Database variable caveat

The async PostgreSQL adapter in `src/postgres-database.js` defines the
following configuration, but application startup currently rejects
`DATABASE_BACKEND=postgres` until callers and migrations are integrated.
`DATABASE_URL` is **not a supported production database switch**; configuring
it alone does not change `src/db.js` from SQLite.

| Variable | Adapter requirement | Secret? | Notes |
|---|---|---|---|
| `DATABASE_URL` | Required if the standalone adapter is explicitly instantiated | **Yes** | PostgreSQL URL with protocol, host, database path, username, and password. Store only in the API host's secret manager. |
| `DATABASE_SSL_CA` | Optional | Treat as controlled connection material | PEM CA bundle for provider trust roots not present in the host's default trust store. TLS certificate verification remains enabled. |
| `DATABASE_POOL_MAX` | Optional; default `10` | No | Integer from `1` to `50`. |
| `DATABASE_CONNECTION_TIMEOUT_MS` | Optional; default `5000` | No | Integer from `1000` to `30000`. |
| `DATABASE_IDLE_TIMEOUT_MS` | Optional; default `30000` | No | Integer from `1000` to `300000`. |
| `DATABASE_STATEMENT_TIMEOUT_MS` | Optional; default `25000` | No | Integer from `1000` to `120000`. |

`NODE_ENV=production` is also required by the adapter. Keep all these
backend-only settings out of Netlify frontend build variables and browser
bundles. The adapter verifies connectivity only; it does not initialize the
application schema or run migrations. Do not configure production to use
`LOCAL_POSTGRES_ENABLED`, `LOCAL_POSTGRES_URL`, `LOCAL_POSTGRES_DATABASE`, or
`LOCAL_POSTGRES_SCHEMA`; those remain restricted to the isolated local
integration harness.

For a SQLite deployment, set `DATABASE_BACKEND=sqlite`, place
`DATABASE_PATH` on mounted durable storage, and use one API instance. Do not
cut over to PostgreSQL until
the application has been wired to the adapter, the complete schema and data
migrations are implemented, and integration, TLS, backup, and restore
procedures have been verified. See
[PRODUCTION-DATABASE-MIGRATION.md](./PRODUCTION-DATABASE-MIGRATION.md).

## Secret lifecycle

1. Generate unique values with a reputable secrets manager or cryptographic
   random generator; do not send values through chat or commit them.
2. Set them directly in the backend provider's secret manager, scoped to the
   correct environment and service.
3. Restrict access to named operators; enable audit trails and MFA where
   available.
4. Rotate provider credentials using provider-supported overlap/revocation
   procedures. Rotate the JWT secret with a plan for token invalidation and
   user reauthentication.
5. Redact values from deployment logs, shell history, support requests, test
   reports, and CI output. Confirm the frontend build contains only the public
   API origin, not backend variables.
