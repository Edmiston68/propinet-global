# PROPINET GLOBAL

Connecting Properties, People and Professionals.

Propinet Global is a responsive property and services marketplace with a browser interface connected to a SQLite-backed API. The original design is preserved while account access, moderated listings, investor collaboration, cleaning requests, enquiries, saved listings, reports, and admin moderation use the backend.

## Local preview

Install dependencies:

```sh
npm install
```

Start the app:

```sh
npm run dev
```

Then open `http://localhost:3000` in a browser.

For mobile testing, forward port 3000 from the VS Code Ports panel or run the app on your local network and open `http://<computer-ip>:3000` from the phone.

## Current architecture

- Front-end remains in [index.html](./index.html), [app.js](./app.js), and [styles.css](./styles.css)
- Netlify builds the existing frontend into `dist/`; it does not publish the backend source or database files
- Backend server is in [server.js](./server.js)
- SQLite database schema and seeded listings are in [src/db.js](./src/db.js)
- Auth and authorization logic live in [src/auth.js](./src/auth.js)
- Environment configuration is defined in [.env.example](./.env.example)

## Connected features

- Secure user registration and login using bcrypt and JWT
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
- Authenticated listing submissions, enquiries, reports, and saved listing actions
- Enquiries persist with the authenticated sender and listing in SQLite; saved listings are scoped to the signed-in user
- Account inbox/outbox for listing enquiries; listing owners can mark received enquiries responded or closed and contact senders by email
- Resend email notifications for listing enquiries, listing submissions, and reports
- Twilio SMS alerts to listing contacts for new enquiries
- Admin dashboard, moderation, and user removal actions
- Health endpoint and production-ready startup configuration
- Dockerfile for container-based deployment preparation

## Important notes

The browser UI requires the Express app (`npm run dev`) to reach the API. If the API is unavailable, the page explicitly reports the problem and displays the illustrative sample listings. Real/database-backed listings use the API for details, enquiries, saved items, and reports; account and enquiry identity is verified by the backend. Supplemental demonstration cards are visibly labeled and have no database record, so only their demonstration saved items and enquiries use browser storage. User accounts, live listings, database-backed saved items, enquiries, and reports do not depend on browser local storage.

## Netlify deployment

The project is a Node.js application with a static browser frontend and a separate Express/SQLite API. Netlify hosts the frontend only; deploy `server.js` and its database on a Node host that supports a persistent disk (or migrate the database to a managed database before using an ephemeral host).

1. Connect the GitHub repository to Netlify. Commit and push all application files (including root `package.json`, `package-lock.json`, source files, tests, and deployment configuration) before triggering the first deploy. Ignore local `node_modules/`, generated `dist/`, `.env` files, and SQLite files under `data/`.
2. Connect the repository to Netlify. The checked-in `netlify.toml` runs `npm run build` and publishes `dist/`.
3. Configure the Netlify environment variable `PUBLIC_API_BASE_URL` to the real, publicly reachable **origin of the Express API** (for example, your actual `https://api.your-domain.com`), with no `/api` suffix. Do not use a sample or placeholder URL. If this variable is empty, the build still succeeds, but the frontend uses same-origin `/api` and API-backed features will not work on a static Netlify site unless the API is available there.
4. Deploy the Express app separately with Node.js 20+ (or build the included Dockerfile) and a persistent disk. Configure production secrets, a stable `JWT_SECRET`, a unique admin account, notification-provider settings, and `DATABASE_PATH` pointing inside the mounted persistent directory (the Dockerfile defaults it to `/app/data/propinet.db`). Mount durable storage at `/app/data`, retain a single API instance when using SQLite, and back up the database using a SQLite-aware backup procedure. Set backend `CORS_ORIGIN` to the exact Netlify site origin (and any custom domain origins), comma-separated if there is more than one. The browser sends API calls directly to the configured API origin.
5. Redeploy the Netlify site after setting or changing `PUBLIC_API_BASE_URL`. Verify the API with `https://<your-api-host>/api/health`, then test registration/login, property and service listings, cleaning requests, investment submissions and alerts, groups and voting, enquiries, and admin review on the deployed frontend.

better-sqlite3 is a native dependency built for one Node major version at a time. After switching Node major versions, rebuild it with `npm run rebuild:native` (`npm rebuild better-sqlite3`). `npm test` runs a `pretest` preflight (`npm run check:native`) that fails fast with this instruction when the binary was built for a different Node version.

Netlify does not run the Express server or persist the SQLite database. Production API functionality requires a deployed API and durable database storage; the Netlify frontend build itself does not require the backend URL to create its static files. On a separate Node host, deploy from the repository root, run `npm ci --omit=dev` and `npm start` (or use the Dockerfile), configure the host's listening port via `PORT`, and provide the persistent `DATABASE_PATH`. SQLite supports one API instance on durable local storage; use a managed database before scaling API instances horizontally.

Adapting this API to Netlify Functions is not recommended with the current design: `better-sqlite3` is a native dependency, and SQLite needs one durable, coordinated storage location, while function instances are ephemeral and may run concurrently. Keep the Express API on a Node host with persistent storage, or migrate to a managed database and then design and test a Functions-compatible API adapter. The current API is deliberately kept as Express rather than presented as serverless-ready.

External property/offer entry uses administrator-only API routes (`POST /api/admin/external-property-listings` and `POST /api/admin/external-investment-opportunities`) and requires source name, HTTPS URL, current price/amount, description, and risk disclosure for investments. The external source is not fetched by the application. Investor alerts can target location, type, and amount; they are sent when a reviewed entry is published. Configure Resend to deliver them.

## Business feature behavior and boundaries

- Property owners and agents can submit sale, rent, and lease listings; they remain unpublished until an administrator verifies them. Buyers and renters can search listings and contact the listing owner.
- Developers, builders, engineers, architects, mechanics, technicians, cleaners, vehicle owners, and machinery owners can register and submit moderated service/listing profiles. Clients can browse providers and contact a listing. Cleaner service requests have a stored status; acknowledging one is not a confirmed booking.
- Users can submit investment opportunities with amounts and risk disclosures. These remain pending until an administrator reviews and publishes them. Members can register interest; the record is not an investment commitment or payment.
- Investors can submit non-binding order requests against reviewed opportunities. Requests reserve capacity against a stated target while submitted or approved; users can cancel submitted requests, and administrators can approve or decline them. Approval is not an investment allocation, payment, or commitment.
- Investor groups support membership, discussions, proposals, and support/oppose votes. Closing a vote marks a proposal approved only when support exceeds opposition; ties and proposals with no votes are rejected. Votes record member preferences only; groups do not custody funds or execute transactions.
- Administrators may add an external property listing or investment opportunity only after manually reviewing its source. External entries keep a source name, HTTPS URL, and current price. The platform does not independently verify title, accuracy, availability, legality, or investment suitability.
- No payment processor, escrow, property transfer, investment subscription, guaranteed return, external source feed, or automatic source scraping is implemented. Investment order requests and group approvals are non-binding workflow records, not financial transactions. External-source imports are an administrator workflow, not a live aggregator. Email alerts require configured Resend credentials and report disabled/failed delivery when unavailable.

The investment/group features may involve regulated financial activity depending on how they are used. Obtain appropriate legal/compliance advice before offering products or facilitating investments. Required risk disclosures are not a substitute for legal review.

Email uses Resend and SMS uses Twilio. Enquiries send an email to the listing owner's account (and the signed-in enquirer) and an SMS alert to the listing contact number; listing submissions and reports email the administrator. Illustrative sample listings do not trigger outbound notifications. Delivery is reported separately from the database write: a provider failure does not discard the saved enquiry/report/listing, and the API response identifies disabled or failed channels. Configure the credentials below in your deployment's secret manager; never commit them or paste them into source files.

Set `RESEND_API_KEY` and an `EMAIL_FROM` address on a domain verified with Resend. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and a Twilio `TWILIO_FROM_NUMBER` in E.164 format. Set `ADMIN_EMAIL` to a deliverable administrator address. The checked-in `.env.example` contains placeholders only. In development, missing provider credentials disable those delivery channels with a startup warning while the application and database continue to work. Production startup requires both provider configurations and a deliverable admin address. Provider accounts, sender/domain verification, and message charges are controlled by Resend and Twilio and may require paid plans.

The app can run locally without a paid subscription. For production, copy `.env.example` to `.env` and replace all placeholders, including `ADMIN_EMAIL`, `JWT_SECRET`, `ADMIN_PASSWORD`, and Resend/Twilio settings, before deployment. Keep `.env` private, set `CORS_ORIGIN` to the public application origin(s), and configure a persistent volume for `/app/data` when using Docker so the SQLite database survives container replacement. The Docker build excludes local environment files and SQLite databases.

## Demo boundaries

This project still includes illustrative Nigerian sample listings and placeholder contact numbers. These are not live offers. Verify title documents, ownership, fees and availability independently before making any decision or payment.
