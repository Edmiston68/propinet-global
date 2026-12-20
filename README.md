# PROPINET GLOBAL

Connecting Properties, People and Professionals.

Propinet Global is a responsive property and services marketplace with a static browser frontend and a separate Express API. SQLite is the default database; PostgreSQL is available for explicitly configured local development only. Account access, moderated listings, investor collaboration, cleaning requests, enquiries, saved listings, reports, and admin moderation use the backend.

## Local preview

Install dependencies:

```sh
npm install
```

Use Node.js 24.22.2 or a later Node 24 patch for production. Node.js 22.23.2
or a later Node 22 patch is supported transitionally. Other major versions are
not currently supported. Node 24.19.0 through 24.21.0 can abort while
garbage-collecting native SQLite statements
([Node.js issue](https://github.com/nodejs/node/issues/65446)).

The locked `better-sqlite3` version needs a native build on Node 24. Install
Python 3, `make`, and a C++ compiler (or the equivalent tools for your
platform) before installing dependencies. After switching Node major versions,
rebuild the native dependency with `npm run rebuild:native` (`npm rebuild better-sqlite3`). This replaces the binary for the previous Node major version; to use both versions without rebuilding, use separate dependency installations in isolated checkouts or containers, running `npm ci` with the intended Node version in each. Do not share or hard-link their `node_modules`. `npm test` runs a `pretest` preflight (`npm run check:native`) that fails fast with this instruction when the binary was built for a different Node version. CI is unaffected because each matrix job runs `npm ci` on its own Node version. The Docker
build installs these tools in a separate dependency-building stage.

Start the app:

```sh
npm run dev
```

Then open `http://localhost:3000` in a browser.

For mobile testing, forward port 3000 from the VS Code Ports panel. The local development command binds to loopback and does not expose the app directly on the local network.

### SQLite listing migration review

SQLite startup preserves existing `is_sample` classifications. If a legacy `listings` table has rows but lacks that column, startup stops because listing provenance cannot be determined safely. Before retrying, keep the application stopped, make a SQLite-aware backup, and have an authorized operator determine each listing's classification from independent evidence. On a verified copy, add `is_sample` with `INTEGER NOT NULL DEFAULT 0` and explicitly set confirmed sample rows to `1` in the same transaction; validate the result before applying the reviewed change to the original database. Do not infer sample status from a missing owner. A database whose column already exists may contain previously incorrect classifications; startup does not automatically repair them, so review any affected rows against trusted records.

### Optional local PostgreSQL development

SQLite remains the default. Local PostgreSQL is available only in an explicit development runtime with `LOCAL_POSTGRES_ENABLED=true`. Configure `LOCAL_POSTGRES_URL` with an explicit database path, set `LOCAL_POSTGRES_DATABASE` to that exact database, and set `LOCAL_POSTGRES_SCHEMA` to a dedicated test schema. Both names must use the `propinet_test_*` prefix. The effective node-postgres host must be `localhost`, an IPv4 address in `127.0.0.0/8`, or the IPv6 loopback address `::1`; URL `host` parameters and the `PGHOST` fallback are included in destination validation. The adapter always sets the configured schema as its search path and is rejected outside an explicit development runtime. It initializes an empty local schema from the current application schema; it does not copy or migrate SQLite data. Keep production on its existing database configuration.

To run the PostgreSQL parity test, set `TEST_POSTGRES_URL` to a disposable loopback PostgreSQL URL and `TEST_POSTGRES_DATABASE` to the exact database named in that URL. The database must use a dedicated `propinet_test_*` name. The test creates and removes an isolated `propinet_test_*` schema; it never uses production data.

The local adapter translates the application's SQLite schema, not arbitrary SQL. It supports SQLite bracket- and backtick-quoted identifiers and defers foreign keys until tables exist. Schema-qualified foreign-key targets, unsupported table definitions and `INSERT OR IGNORE` are rejected; SQLite's ignored `MATCH` names retain its `MATCH SIMPLE` behavior. Reopening fails if an existing foreign key differs from the requested definition instead of replacing it. This is not a schema migration mechanism. PostgreSQL bigint results outside JavaScript's safe integer range are rejected rather than rounded. A query timeout closes the local connection, which must be recreated before reuse.

### Continuous integration

CI checks configuration consistency, runs `npm ci` and the complete `npm test` suite on Node 22 and 24, builds the Netlify frontend with a non-production example API origin, and builds the Docker image. The test job provisions an ephemeral PostgreSQL 17 service and sets `REQUIRE_POSTGRES_TESTS=true`, so the token-version migration, PostgreSQL parity and password-reset tests must execute rather than skip. Tests use a dedicated disposable `propinet_test_ci` database and randomized schemas, which are removed during teardown. The configuration check uses Ruby and Python 3.11 or newer on the GitHub-hosted runner.

Local test runs may omit `TEST_POSTGRES_URL` and `TEST_POSTGRES_DATABASE`; PostgreSQL integration tests then remain skipped. To require them locally, set `REQUIRE_POSTGRES_TESTS=true` and provide those variables for a disposable loopback database named with the `propinet_test_*` prefix. Do not point test settings at production or a database containing user data.

## Current architecture

- Front-end remains in [index.html](./index.html), [app.js](./app.js), [styles.css](./styles.css), and the shared [currency-data.js](./currency-data.js) and [phone-data.js](./phone-data.js)
- Netlify builds the existing frontend into `dist/`; it does not publish the backend source or database files
- Backend server is in [server.js](./server.js)
- SQLite database schema and seeded listings are in [src/db.js](./src/db.js); PostgreSQL is an opt-in, local-development-only backend
- Auth and authorization logic live in [src/auth.js](./src/auth.js)
- Environment configuration is defined in [.env.example](./.env.example)

## Connected features

- User registration and login with versioned scrypt password hashes and JWT.
  New and changed passwords must be at least 8 characters and at most 1024
  UTF-8 bytes. Existing bcrypt hashes retain their original login behavior,
  including 72-byte prefix collisions, until explicitly changed or reset;
  login never migrates credentials. To migrate, use **Your profile > Change
  password**, or complete the email reset flow; choose a different password.
  An old bcrypt hash cannot distinguish passwords with the same first 72 bytes,
  even through a multibyte character. Anyone with that effective prefix can
  authenticate or change the password; use verified email reset if compromise
  is suspected. Newly bootstrapped administrator credentials use scrypt, with a
  1024-byte configuration limit. Existing administrator hashes remain unchanged,
  except for the existing startup safeguard that rotates or disables the known
  development-default credentials and invalidates their sessions. Explicit
  password changes and resets also sign out all sessions.
- The login and administrator login dialogs offer password recovery. Reset links
  expire after 30 minutes and use a URL fragment, which is removed from browser
  history before the form is displayed. The API stores only token hashes,
  rate-limits requests and invalidates sessions on reset. To enable delivery,
  configure existing `RESEND_API_KEY`, `EMAIL_FROM`, and `PUBLIC_SITE_URL` on
  the API host. `PUBLIC_SITE_URL` must be the trusted HTTPS frontend origin
  (loopback HTTP is allowed only in local development). Missing email settings
  disable delivery; an invalid site origin prevents sending. Responses remain
  generic even if delivery fails, so monitor server logs and provider status.
  Treat reset links as secrets; mail providers, browser extensions and anyone
  with access to the recipient mailbox can see them.
- Admin authentication middleware and default admin bootstrap
- SQLite database with users, listings, messages, reports, saved listings and audit logs
- Investment opportunities with prices, mandatory risk disclosures, member interest records, and admin review
- Non-binding investment order requests with minimum/target checks, cancellation, admin approval/decline, and email notifications
- Investor email alert preferences for reviewed opportunities and external property listings
- Investor groups with membership-gated discussions, proposals, and majority-based approval results
- Cleaner/service-provider listings and service requests with provider acknowledgement or decline
- Moderated professional profiles for builders, engineers, architects, developers, mechanics, and technicians
- Admin-reviewed external property listings with source, current price, attribution link, and investor alerts
- API-backed active listings and property detail refresh
- Search supports listing location, country, property/service type, currency-aware maximum price, and sorting filters
- WhatsApp links validate international-format numbers and normalize Nigerian local numbers to E.164 digits
- Listing currency is derived from the property's country, not the visitor's location; new listings store an ISO country code and its corresponding original currency. Existing source currencies are preserved. Country mappings cover Nigeria, the US, UK, euro-area countries, and other supported international markets
- Visitors can choose a preferred display currency or view each listing as originally priced; optional conversions are labeled estimates, retain the original price, and never affect stored listing amounts
- Authenticated listing submissions, enquiries, reports, and saved listing actions
- Enquiries persist with the authenticated sender and listing in SQLite; saved listings are scoped to the signed-in user
- Account inbox/outbox for listing enquiries; listing owners can mark received enquiries responded or closed and contact senders by email
- Resend email notifications for listing enquiries, listing submissions, and reports
- Twilio SMS alerts to listing contacts for new enquiries
- Admin dashboard, moderation, and user removal actions
- Health endpoint and production startup environment validation
- Dockerfile for container-based deployment preparation

## Important notes

The browser UI requires the Express app (`npm run dev`) to reach the API. If the API is unavailable, the page explicitly reports the problem and displays the illustrative sample listings. Real/database-backed listings use the API for details, enquiries, saved items, and reports; account and enquiry identity is verified by the backend. Supplemental demonstration cards are visibly labeled and have no database record, so only their demonstration saved items and enquiries use browser storage. User accounts, live listings, database-backed saved items, enquiries, and reports do not depend on browser local storage.

Currency conversions use the public `open.er-api.com` daily reference-rate endpoint in the browser and for matching NGN-denominated international property alert limits. The browser caches rates locally for up to 12 hours and may use a cached rate for up to 7 days when the provider is unavailable; the API uses the same freshness windows in memory. Converted values are estimates for display and alert matching only; original listing currency and price remain unchanged. When no usable API rate is available, an alert with NGN amount limits is not sent for that foreign-currency property. Exchange rates require an internet connection and are not a quote, offer, or transaction rate.

## Netlify deployment

For the primary deployment procedure and release gates, see
[PRODUCTION-DEPLOYMENT-GUIDE.md](./PRODUCTION-DEPLOYMENT-GUIDE.md).

The project is a Node.js application with a static browser frontend and a separate Express/SQLite API. Netlify hosts the frontend only; deploy `server.js` and its database on a Node host that supports a persistent disk (or migrate the database to a managed database before using an ephemeral host).

1. Connect the GitHub repository to Netlify. Commit and push all application files (including root `package.json`, `package-lock.json`, source files, tests, and deployment configuration) before triggering the first deploy. Ignore local `node_modules/`, generated `dist/`, `.env` files, and SQLite files under `data/`.
2. Connect the repository to Netlify. The checked-in `netlify.toml` runs `npm run build` and publishes `dist/`.
3. Configure the Netlify environment variable `PUBLIC_API_BASE_URL` to the real, publicly reachable **origin of the Express API** (for example, your actual `https://api.your-domain.com`), with no `/api` suffix, path, credentials, query, or fragment. Netlify builds fail if this is missing or malformed. Use a separate valid API origin for deploy previews if their API differs; never use a sample or placeholder URL.
4. Deploy the Express app separately with a supported Node.js version (preferably Node 24.22.2 or a later Node 24 patch), or build the included Dockerfile, and use a persistent disk. Set backend `CORS_ORIGIN` to the exact HTTPS Netlify site origin and any custom domain origins, comma-separated if there is more than one; production startup fails when it is missing, invalid, or not HTTPS. CORS is exact-origin allowlisted and includes credentials. Configure `TRUST_PROXY` only when the API is behind a trusted reverse proxy: use a decimal hop count from `0` to `10`, or a comma-separated list of exact proxy IP addresses and CIDR ranges (IPv4 prefixes `/16` to `/32`; IPv6 prefixes `/48` to `/128`). Use only addresses/ranges controlled by the proxy infrastructure; broad trust rules and proxy aliases are rejected. Leave `TRUST_PROXY` unset for direct client connections, which disables forwarded-IP trust. Ensure the proxy overwrites or safely appends `X-Forwarded-For`; hop-count mode is safe only when the proxy chain length is fixed. Incorrect proxy trust can let clients spoof the IP used by authentication rate limits. Configure production secrets, a stable `JWT_SECRET`, a unique admin account, notification-provider settings, and `DATABASE_PATH` pointing inside the mounted persistent directory (the Dockerfile defaults it to `/app/data/propinet.db`). Mount durable storage at `/app/data`, retain a single API instance when using SQLite, and back up the database using a SQLite-aware backup procedure. The browser sends API calls directly to the configured API origin.
5. On the API host, configure `PORT`, `DATABASE_BACKEND=sqlite`, `DATABASE_PATH`, `JWT_SECRET` (at least 32 random characters), `ADMIN_EMAIL`, `ADMIN_PASSWORD` (at least 12 characters and at most 1024 UTF-8 bytes, not a default or repeated value), `CORS_ORIGIN`, and, only if applicable, `TRUST_PROXY` using the supported formats above. Keep `AUTHENTICATION_ENABLED=false`, `MARKETPLACE_ENABLED=false`, and `ENQUIRIES_ENABLED=false` during initial production verification, then enable each independently after its deployed end-to-end checks pass. Production rejects repeated JWT secrets and loopback CORS origins; use randomly generated secrets and public HTTPS origins. Configure `RESEND_API_KEY` and `EMAIL_FROM` for email, and `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` for SMS; production startup requires both notification providers. Configure the payment and public-site settings only after provider, compliance, webhook, and verification prerequisites are complete. Store secrets in the host's secret manager, not Netlify frontend variables.

Only `NODE_ENV=development` combined with `PROPINET_LOCAL_DEVELOPMENT=true`, a loopback `HOST`, and no recognized deployment marker is treated as local development. The `npm run dev` command sets these local-only values. An unset or other `NODE_ENV`, a missing opt-in, a non-loopback host, or a recognized deployment marker requires production JWT, administrator, and CORS configuration. These environments must also explicitly set `DATABASE_BACKEND=sqlite` and a persistent `DATABASE_PATH`; PostgreSQL application startup remains disabled.

6. Redeploy the Netlify site after setting or changing `PUBLIC_API_BASE_URL`. Verify the API with `https://<your-api-host>/api/ready` and `https://<your-api-host>/api/health`, then enable and test registration/login, property and service listings, cleaning requests, investment submissions and alerts, groups and voting, enquiries, and admin review on the deployed frontend in the documented order.

If production reuses a development database, startup creates the configured `ADMIN_EMAIL` administrator if it does not exist, or retains it if it is already an administrator. Startup refuses to promote an existing non-administrator account. A default bootstrap administrator still using the default password is demoted and locked when a different administrator is configured; if the default email is retained, its default password is rotated.

Netlify does not run the Express server or persist the SQLite database. Production API functionality requires a deployed API and durable database storage. Netlify builds require `PUBLIC_API_BASE_URL` as described above; a local build without it falls back to same-origin `/api`. On a separate Node host, deploy from the repository root, run `npm ci --omit=dev` and `npm start` (or use the Dockerfile), configure the host's listening port via `PORT`, and provide the persistent `DATABASE_PATH`. SQLite supports one API instance on durable local storage; use a managed database before scaling API instances horizontally.

Adapting this API to Netlify Functions is not recommended with the current design: `better-sqlite3` is a native dependency, and SQLite needs one durable, coordinated storage location, while function instances are ephemeral and may run concurrently. Keep the Express API on a Node host with persistent storage, or migrate to a managed database and then design and test a Functions-compatible API adapter. The current API is deliberately kept as Express rather than presented as serverless-ready.

External property/offer entry uses administrator-only API routes (`POST /api/admin/external-property-listings` and `POST /api/admin/external-investment-opportunities`) and requires source name, HTTPS URL, current price/amount, description, and risk disclosure for investments. The external source is not fetched by the application. Investor alerts can target location, type, and amount; they are sent when a reviewed entry is published. Configure Resend to deliver them.

## Business feature behavior and boundaries

- Property owners and agents can submit sale, rent, and lease listings; they remain unpublished until an administrator verifies them. Buyers and renters can search listings and contact the listing owner.
- Developers, builders, engineers, architects, mechanics, technicians, cleaners, vehicle owners, and machinery owners can register and submit moderated service/listing profiles. Clients can browse providers and contact a listing. Cleaner service requests have a stored status; acknowledging one is not a confirmed booking.
- Users can submit investment opportunities with amounts and risk disclosures. These remain pending until an administrator reviews and publishes them. Members can register interest; the record is not an investment commitment or payment.
- Investors can submit non-binding order requests against reviewed opportunities. Requests reserve capacity against a stated target while submitted or approved; users can cancel submitted requests, and administrators can approve or decline them. Approval is not an investment allocation, payment, or commitment.
- Investor groups support membership, discussions, proposals, and support/oppose votes. Closing a vote marks a proposal approved only when support exceeds opposition; ties and proposals with no votes are rejected. Votes record member preferences only; groups do not custody funds or execute transactions.
- Auth routes limit registrations to 10 attempts per IP per 15 minutes, login requests to 30 per IP per 15 minutes, and failed attempts to 5 per account/IP pair per 15 minutes. Limits are stored in SQLite and use Express's resolved client IP. When behind a reverse proxy, configure `TRUST_PROXY` as a fixed decimal hop count (`0`–`10`) or exact trusted proxy IPs/CIDR ranges (IPv4 `/16`–`/32`, IPv6 `/48`–`/128`); do not set it to `true`, a wildcard, or an entire address space. Verify the host's proxy chain and forwarding-header behavior so untrusted clients cannot supply the rate-limiting IP.
- Submitted listing reports are tracked as new, reviewed, and resolved. Administrators record review notes, reviewer/timestamps, and a required resolution note; report transitions are audited and only administrators can change report status.
- Administrators may add an external property listing or investment opportunity only after manually reviewing its source. External entries keep a source name, HTTPS URL, and current price. The platform does not independently verify title, accuracy, availability, legality, or investment suitability.
- Cleaner service requests can be acknowledged by the provider and marked completed by the customer. Completion is still not a booking payment; it only provides an auditable basis for an administrator to invoice the provider using the configured service commission.
- Investment order requests and group approvals are non-binding workflow records, not financial transactions or investment subscriptions. External-source imports are an administrator workflow, not a live aggregator. No escrow, property transfer, guaranteed return, external source feed, or automatic source scraping is implemented.

## Monetization and payment configuration

- Basic accounts and registration remain free. The public plan catalog includes configurable monthly and annual premium plans for property owners, agents, builders, engineers, cleaners, mechanics, technicians, and investors. Suggested starting prices are NGN 1,500–5,000/month, with annual options priced at ten monthly payments; administrators can change each plan's price and currency in **Admin → Billing setup**. Active property-owner and professional plans receive a premium badge and additional listing visibility; no plan renews automatically.
- Owners can purchase one-time featured promotion for active, approved, non-sample property or service listings. Businesses can submit a sponsored 30-day campaign for homepage or property-audience placement. Administrators review campaign content and set the campaign price; an approved campaign remains unpublished until its invoice is paid and verified by the provider.
- Administrators configure sale, purchase, rental, lease, and completed-service commission percentages. Property commissions are invoiced after administrator confirmation of a completed transaction. Cleaning-service commissions require the customer to confirm the acknowledged request as completed, after which an administrator issues an invoice using the declared transaction amount and configured rate. These are auditable manual invoices, not automatic transaction deductions; the marketplace does not yet process property closings or service booking payments.
- The admin dashboard separates confirmed subscription, advertising, and commission revenue by currency, and records invoices, payment status, provider reference, and receipts. Only verified provider events mark an invoice paid. Users must explicitly consent to each one-time payment.
- Hosted checkout adapters support Paystack for NGN and Stripe for NGN, USD, GBP, or EUR. The application stores transaction references and payment status only; card details are entered on the provider's hosted checkout and are never stored by Propinet. Payment processing is **disabled by default**. Keep `PAYMENTS_ENABLED=false` until provider accounts and credentials are configured in the backend secret manager, sandbox checkout and signed webhook delivery have been tested end-to-end, and legal/compliance approval is documented. Configure `BILLING_PROVIDER=paystack` with `PAYSTACK_SECRET_KEY` and `PAYSTACK_WEBHOOK_SECRET`, or `BILLING_PROVIDER=stripe` with `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`; both require the HTTPS `PUBLIC_SITE_URL`. Only after verification set `PAYMENTS_VERIFICATION_TESTED=true`, `PAYMENTS_COMPLIANCE_APPROVED=true`, and `PAYMENTS_ENABLED=true` in the API environment. Never put provider secrets in frontend variables, Netlify build variables, or source code. Webhook endpoints are `/api/monetization/webhooks/paystack` and `/api/monetization/webhooks/stripe`.
- The flags are deployment controls, not evidence that a provider account or verification exists. Do not mark the verification flag until the configured deployment has been tested end-to-end. Provider onboarding, supported-country availability, payment methods, webhook delivery, HTTPS, legal terms, refunds, and compliance approval remain deployment/operator responsibilities. The current live Netlify site is static: payment checkout and account history require the separately deployed API and durable database described above.

Investment and payment features may involve regulated financial activity depending on how they are used. Obtain appropriate legal/compliance advice before offering products or facilitating investments. Required risk disclosures are not a substitute for legal review.

The investment/group features may involve regulated financial activity depending on how they are used. Obtain appropriate legal/compliance advice before offering products or facilitating investments. Required risk disclosures are not a substitute for legal review.

Email uses Resend and SMS uses Twilio. Enquiries send an email to the listing owner's account (and the signed-in enquirer) and an SMS alert to the listing contact number; listing submissions and reports email the administrator. Illustrative sample listings do not trigger outbound notifications. Delivery is reported separately from the database write: a provider failure does not discard the saved enquiry/report/listing, and the API response identifies disabled or failed channels. Configure the credentials below in your deployment's secret manager; never commit them or paste them into source files.

Set `RESEND_API_KEY` and an `EMAIL_FROM` address on a domain verified with Resend. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and a Twilio `TWILIO_FROM_NUMBER` in E.164 format. Set `ADMIN_EMAIL` to a deliverable administrator address. The checked-in `.env.example` contains placeholders only. In development, missing provider credentials disable those delivery channels with a startup warning while the application and database continue to work. Production startup requires both provider configurations and a deliverable admin address. Provider accounts, sender/domain verification, and message charges are controlled by Resend and Twilio and may require paid plans.

The app can run locally without a paid subscription. For production, copy `.env.example` to `.env` and replace all placeholders, including `ADMIN_EMAIL`, `JWT_SECRET`, `ADMIN_PASSWORD`, and Resend/Twilio settings, before deployment. Keep `.env` private, set `CORS_ORIGIN` to the public application origin(s), and configure a persistent volume for `/app/data` when using Docker so the SQLite database survives container replacement. The Docker build excludes local environment files and SQLite databases.

## Demo boundaries

This project still includes illustrative Nigerian sample listings and placeholder contact numbers. These are not live offers. Verify title documents, ownership, fees and availability independently before making any decision or payment.
