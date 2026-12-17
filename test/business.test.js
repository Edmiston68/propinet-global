const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');

const availablePort = async () => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
};

const jsonRequest = async (baseUrl, endpoint, { token, ...options } = {}) => {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${baseUrl}/api${endpoint}`, { ...options, headers });
  const body = await response.json();
  return { response, body };
};

test('business API supports moderated opportunities, alerts, groups, trades, and cleaning requests', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-business-'));
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const databasePath = path.join(directory, 'nested', 'data', 'test.sqlite');
  const childEnvironment = {
    ...process.env,
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1',
    JWT_SECRET: randomBytes(32).toString('hex'),
    PORT: String(port),
    DATABASE_PATH: databasePath,
    CORS_ORIGIN: 'https://propinet.test',
    RESEND_API_KEY: '',
    EMAIL_FROM: '',
    TWILIO_ACCOUNT_SID: '',
    TWILIO_AUTH_TOKEN: '',
    TWILIO_FROM_NUMBER: ''
  };
  for (const name of Object.keys(childEnvironment)) {
    if (
      name !== 'DATABASE_PATH'
      && /^(?:DATABASE_|LOCAL_POSTGRES_|POSTGRES_|DB_|PG)/.test(name)
    ) {
      delete childEnvironment[name];
    }
  }
  const serverProcess = spawn(process.execPath, ['-e', `
    global.fetch = async input => {
      const url = String(typeof input === 'string' ? input : input?.url);
      if (!/^https:\\/\\/open\\.er-api\\.com\\/v6\\/latest\\/(?:GBP|USD)$/.test(url)) {
        throw new Error(\`Blocked unexpected outbound fetch in business integration test: \${url}\`);
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ result: 'success', rates: { NGN: 2000 } })
      };
    };
    require('./server');
  `], {
    cwd: path.resolve(__dirname, '..'),
    env: childEnvironment,
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let serverErrors = '';
  serverProcess.stderr.setEncoding('utf8');
  serverProcess.stderr.on('data', chunk => { serverErrors += chunk; });
  t.after(async () => {
    if (serverProcess.exitCode === null) {
      const exited = once(serverProcess, 'exit');
      serverProcess.kill('SIGTERM');
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (serverProcess.exitCode !== null) break;
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      ready = response.ok;
      if (ready) break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  assert.equal(ready, true, `API server did not start: ${serverErrors}`);

  const phoneData = await fetch(`${baseUrl}/phone-data.js`);
  assert.equal(phoneData.status, 200);
  assert.match(await phoneData.text(), /normalizeWhatsAppNumber/);

  const allowedPreflight = await fetch(`${baseUrl}/api/health`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://propinet.test',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type'
    }
  });
  assert.equal(allowedPreflight.status, 204);
  assert.equal(allowedPreflight.headers.get('access-control-allow-origin'), 'https://propinet.test');
  const allowedMethods = allowedPreflight.headers.get('access-control-allow-methods').toLowerCase().split(',').map(value => value.trim());
  const allowedHeaders = allowedPreflight.headers.get('access-control-allow-headers').toLowerCase().split(',').map(value => value.trim());
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) assert.ok(allowedMethods.includes(method));
  for (const header of ['authorization', 'content-type']) assert.ok(allowedHeaders.includes(header));
  const deniedOrigin = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://untrusted.test' }
  });
  assert.equal(deniedOrigin.status, 403);

  const invalidJson = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{'
  });
  assert.equal(invalidJson.status, 400);
  assert.equal((await invalidJson.json()).message, 'Invalid request body.');

  const oversizedJson = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'x'.repeat(2 * 1024 * 1024 + 1) })
  });
  assert.equal(oversizedJson.status, 413);
  assert.equal((await oversizedJson.json()).message, 'Request body is too large.');

  const malformedPassword = await jsonRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Malformed Password',
      email: 'malformed@propinet.test',
      password: { value: 'not-a-string' },
      role: 'buyer'
    })
  });
  assert.equal(malformedPassword.response.status, 400);

  const sampleListings = await jsonRequest(baseUrl, '/listings');
  assert.ok(sampleListings.body.listings.some(listing => listing.sample && !listing.verified));

  const registration = await jsonRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Test Investor',
      email: 'investor@propinet.test',
      password: 'strong-test-password',
      role: 'investor',
      isAdmin: true,
      is_admin: 1
    })
  });
  assert.equal(registration.response.status, 201);
  assert.equal(registration.body.user.isAdmin, false);
  const investorToken = registration.body.token;
  assert.equal((await jsonRequest(baseUrl, '/investor-groups')).response.status, 401);
  const emptyInvestorGroups = await jsonRequest(baseUrl, '/investor-groups', { token: investorToken });
  assert.equal(emptyInvestorGroups.response.status, 200);
  assert.deepEqual(emptyInvestorGroups.body, { groups: [] });
  const internationalListing = await jsonRequest(baseUrl, '/listings', {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({
      title: 'Country-priced listing',
      type: 'sale',
      propertyType: 'Apartment',
      location: 'London',
      countryCode: 'GB',
      price: 250000,
      description: 'Country determines the listing currency.',
      contact: '+442079460000'
    })
  });
  assert.equal(internationalListing.response.status, 201);
  assert.equal(internationalListing.body.listing.countryCode, 'GB');
  assert.equal(internationalListing.body.listing.currency, 'GBP');
  const secondRegistration = await jsonRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Group Member',
      email: 'member@propinet.test',
      password: 'strong-test-password',
      role: 'investor'
    })
  });
  assert.equal(secondRegistration.response.status, 201);
  assert.equal((await jsonRequest(baseUrl, '/investment-orders')).response.status, 401);
  const emptyOrders = await jsonRequest(baseUrl, '/investment-orders', {
    token: secondRegistration.body.token
  });
  assert.equal(emptyOrders.response.status, 200);
  assert.deepEqual(emptyOrders.body, { orders: [] });
  const invalidRole = await jsonRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Bad Role',
      email: 'bad-role@propinet.test',
      password: 'strong-test-password',
      role: 'administrator'
    })
  });
  assert.equal(invalidRole.response.status, 400);

  const initialOpportunities = await jsonRequest(baseUrl, '/investment-opportunities');
  assert.equal(initialOpportunities.response.status, 200);
  assert.deepEqual(initialOpportunities.body, { opportunities: [] });

  assert.equal((await jsonRequest(baseUrl, '/investor-alerts')).response.status, 401);
  const emptyPreferences = await jsonRequest(baseUrl, '/investor-alerts', { token: investorToken });
  assert.equal(emptyPreferences.response.status, 200);
  assert.deepEqual(emptyPreferences.body.alerts, {
    locations: [],
    investmentTypes: [],
    minimumInvestment: null,
    maximumInvestment: null,
    emailEnabled: true
  });

  const preferences = await jsonRequest(baseUrl, '/investor-alerts', {
    token: investorToken,
    method: 'PUT',
    body: JSON.stringify({
      locations: ['Lagos'],
      investmentTypes: ['equity', 'property'],
      minimumInvestment: 1000000,
      maximumInvestment: 10000000,
      emailEnabled: true
    })
  });
  assert.equal(preferences.response.status, 200);
  const savedPreferences = await jsonRequest(baseUrl, '/investor-alerts', { token: investorToken });
  assert.deepEqual(savedPreferences.body.alerts, {
    locations: ['lagos'],
    investmentTypes: ['equity', 'property'],
    minimumInvestment: 1000000,
    maximumInvestment: 10000000,
    emailEnabled: true
  });
  const otherUserPreferences = await jsonRequest(baseUrl, '/investor-alerts', {
    token: secondRegistration.body.token
  });
  assert.deepEqual(otherUserPreferences.body.alerts, {
    locations: [],
    investmentTypes: [],
    minimumInvestment: null,
    maximumInvestment: null,
    emailEnabled: true
  });

  const proposal = await jsonRequest(baseUrl, '/investment-opportunities', {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({
      title: 'Lagos residential development',
      description: 'Development opportunity subject to due diligence.',
      location: 'Lagos',
      investmentType: 'equity',
      minimumInvestment: 2500000,
      targetAmount: 25000000,
      expectedReturn: 'Not guaranteed',
      riskDisclosure: 'Capital may be lost; returns and liquidity are not guaranteed.'
    })
  });
  assert.equal(proposal.response.status, 201);
  const pendingOpportunities = await jsonRequest(baseUrl, '/investment-opportunities');
  assert.equal(pendingOpportunities.body.opportunities.some(item => item.title === 'Lagos residential development'), false);

  const adminLogin = await jsonRequest(baseUrl, '/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@propinet.global', password: 'Admin@1234' })
  });
  assert.equal(adminLogin.response.status, 200);
  const adminToken = adminLogin.body.token;
  const verify = await jsonRequest(baseUrl, `/admin/investment-opportunities/${proposal.body.opportunity.id}/verify`, {
    method: 'POST',
    token: adminToken
  });
  assert.equal(verify.response.status, 200);
  assert.equal(verify.body.matchedInvestors, 1);
  assert.equal(verify.body.notifications[0].status, 'disabled');
  const verifiedOpportunities = await jsonRequest(baseUrl, '/investment-opportunities');
  assert.equal(verifiedOpportunities.response.status, 200);
  assert.equal(verifiedOpportunities.body.opportunities.length, 1);
  assert.equal(verifiedOpportunities.body.opportunities[0].id, proposal.body.opportunity.id);
  const duplicateVerify = await jsonRequest(baseUrl, `/admin/investment-opportunities/${proposal.body.opportunity.id}/verify`, {
    method: 'POST',
    token: adminToken
  });
  assert.equal(duplicateVerify.response.status, 409);

  const external = await jsonRequest(baseUrl, '/admin/external-investment-opportunities', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      title: 'Reviewed source opportunity',
      description: 'Externally sourced offer pending independent investor diligence.',
      location: 'Lagos Island',
      investmentType: 'equity',
      minimumInvestment: 3000000,
      targetAmount: 30000000,
      expectedReturn: '',
      riskDisclosure: 'Terms and capital risk must be reviewed with the source.',
      sourceName: 'Verified example source',
      sourceUrl: 'https://investments.example.test/opportunity/12'
    })
  });
  assert.equal(external.response.status, 201);
  assert.equal(external.body.matchedInvestors, 1);
  assert.equal(external.body.notifications[0].status, 'disabled');
  const publicOpportunities = await jsonRequest(baseUrl, '/investment-opportunities');
  assert.equal(publicOpportunities.body.opportunities.length, 2);
  assert.equal(publicOpportunities.body.opportunities.find(item => item.external).sourceVerified, true);

  const belowMinimumOrder = await jsonRequest(
    baseUrl,
    `/investment-opportunities/${external.body.opportunity.id}/orders`,
    {
      method: 'POST',
      token: investorToken,
      body: JSON.stringify({ amount: 2999999 })
    }
  );
  assert.equal(belowMinimumOrder.response.status, 400);
  const firstOrder = await jsonRequest(
    baseUrl,
    `/investment-opportunities/${external.body.opportunity.id}/orders`,
    {
      method: 'POST',
      token: investorToken,
      body: JSON.stringify({ amount: 3000000, message: 'Please share the current terms.' })
    }
  );
  assert.equal(firstOrder.response.status, 201);
  assert.equal(firstOrder.body.order.status, 'submitted');
  assert.match(firstOrder.body.message, /No payment or investment was made/);
  assert.equal(firstOrder.body.notification.status, 'disabled');
  const duplicateOrder = await jsonRequest(
    baseUrl,
    `/investment-opportunities/${external.body.opportunity.id}/orders`,
    {
      method: 'POST',
      token: investorToken,
      body: JSON.stringify({ amount: 3000000 })
    }
  );
  assert.equal(duplicateOrder.response.status, 409);
  const targetExceeded = await jsonRequest(
    baseUrl,
    `/investment-opportunities/${external.body.opportunity.id}/orders`,
    {
      method: 'POST',
      token: secondRegistration.body.token,
      body: JSON.stringify({ amount: 27000001 })
    }
  );
  assert.equal(targetExceeded.response.status, 409);
  const secondOrder = await jsonRequest(
    baseUrl,
    `/investment-opportunities/${external.body.opportunity.id}/orders`,
    {
      method: 'POST',
      token: secondRegistration.body.token,
      body: JSON.stringify({ amount: 27000000 })
    }
  );
  assert.equal(secondOrder.response.status, 201);

  const ownOrders = await jsonRequest(baseUrl, '/investment-orders', { token: investorToken });
  assert.equal(ownOrders.body.orders.length, 1);
  assert.equal(ownOrders.body.orders[0].opportunityTitle, 'Reviewed source opportunity');
  const secondUserOrders = await jsonRequest(baseUrl, '/investment-orders', {
    token: secondRegistration.body.token
  });
  assert.deepEqual(secondUserOrders.body.orders.map(order => order.id), [secondOrder.body.order.id]);
  const adminDashboard = await jsonRequest(baseUrl, '/admin/dashboard', { token: adminToken });
  assert.equal(adminDashboard.body.stats.pendingInvestmentOrders, 2);
  assert.equal(adminDashboard.body.investmentOrders.length, 2);
  const unauthorizedReview = await jsonRequest(
    baseUrl,
    `/admin/investment-orders/${firstOrder.body.order.id}/review`,
    {
      method: 'POST',
      token: investorToken,
      body: JSON.stringify({ status: 'approved' })
    }
  );
  assert.equal(unauthorizedReview.response.status, 403);
  const reviewFailureDatabase = new Database(databasePath);
  try {
    reviewFailureDatabase.exec(`
      CREATE TRIGGER reject_investment_order_audit
      BEFORE INSERT ON admin_audit_log
      WHEN NEW.action = 'investment_order_reviewed'
      BEGIN
        SELECT RAISE(ABORT, 'characterization investment audit failure');
      END;
    `);
  } finally {
    reviewFailureDatabase.close();
  }
  const failedOrderReview = await jsonRequest(
    baseUrl,
    `/admin/investment-orders/${firstOrder.body.order.id}/review`,
    {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ status: 'approved' })
    }
  );
  assert.equal(failedOrderReview.response.status, 500);
  const verifyFailedOrderReview = new Database(databasePath);
  try {
    assert.equal(
      verifyFailedOrderReview.prepare('SELECT status FROM investment_orders WHERE id = ?')
        .get(firstOrder.body.order.id).status,
      'submitted'
    );
    assert.equal(
      verifyFailedOrderReview.prepare(`
        SELECT COUNT(*) AS count FROM admin_audit_log
        WHERE action = 'investment_order_reviewed'
      `).get().count,
      0
    );
    verifyFailedOrderReview.exec('DROP TRIGGER reject_investment_order_audit');
  } finally {
    verifyFailedOrderReview.close();
  }
  const approveOrder = await jsonRequest(
    baseUrl,
    `/admin/investment-orders/${firstOrder.body.order.id}/review`,
    {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ status: 'approved' })
    }
  );
  assert.equal(approveOrder.response.status, 200);
  assert.match(approveOrder.body.message, /No payment or investment was made/);
  const cancelApprovedOrder = await jsonRequest(
    baseUrl,
    `/investment-orders/${firstOrder.body.order.id}/cancel`,
    { method: 'POST', token: investorToken }
  );
  assert.equal(cancelApprovedOrder.response.status, 409);
  const declineOrder = await jsonRequest(
    baseUrl,
    `/admin/investment-orders/${secondOrder.body.order.id}/review`,
    {
      method: 'POST',
      token: adminToken,
      body: JSON.stringify({ status: 'declined' })
    }
  );
  assert.equal(declineOrder.response.status, 200);
  const retryOrder = await jsonRequest(
    baseUrl,
    `/investment-opportunities/${external.body.opportunity.id}/orders`,
    {
      method: 'POST',
      token: secondRegistration.body.token,
      body: JSON.stringify({ amount: 27000000 })
    }
  );
  assert.equal(retryOrder.response.status, 201);
  const cancelOrder = await jsonRequest(
    baseUrl,
    `/investment-orders/${retryOrder.body.order.id}/cancel`,
    { method: 'POST', token: secondRegistration.body.token }
  );
  assert.equal(cancelOrder.response.status, 200);
  const orderAfterCancel = await jsonRequest(
    baseUrl,
    '/investment-orders',
    { token: secondRegistration.body.token }
  );
  assert.equal(orderAfterCancel.body.orders[0].status, 'cancelled');

  const concurrentOpportunity = await jsonRequest(baseUrl, '/admin/external-investment-opportunities', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      title: 'Concurrent reservation fixture',
      description: 'Synthetic opportunity for target-reservation characterization.',
      location: 'Lagos',
      investmentType: 'equity',
      minimumInvestment: 1000000,
      targetAmount: 10000000,
      riskDisclosure: 'Synthetic test data only; no investment or payment is made.',
      sourceName: 'Test source',
      sourceUrl: 'https://investments.example.test/concurrency'
    })
  });
  assert.equal(concurrentOpportunity.response.status, 201);
  const concurrentOrders = await Promise.all([
    jsonRequest(baseUrl, `/investment-opportunities/${concurrentOpportunity.body.opportunity.id}/orders`, {
      method: 'POST',
      token: investorToken,
      body: JSON.stringify({ amount: 6000000 })
    }),
    jsonRequest(baseUrl, `/investment-opportunities/${concurrentOpportunity.body.opportunity.id}/orders`, {
      method: 'POST',
      token: secondRegistration.body.token,
      body: JSON.stringify({ amount: 6000000 })
    })
  ]);
  assert.deepEqual(
    concurrentOrders.map(result => result.response.status).sort(),
    [201, 409]
  );
  const verifyReservations = new Database(databasePath);
  try {
    assert.equal(
      verifyReservations.prepare(`
        SELECT COALESCE(SUM(amount), 0) AS reserved
        FROM investment_orders WHERE opportunity_id = ? AND status IN ('submitted', 'approved')
      `).get(concurrentOpportunity.body.opportunity.id).reserved,
      6000000
    );
  } finally {
    verifyReservations.close();
  }

  const externalProperty = await jsonRequest(baseUrl, '/admin/external-property-listings', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      title: 'Reviewed apartment listing',
      type: 'sale',
      propertyType: 'Apartment',
      location: 'Lagos Mainland',
      countryCode: 'NG',
      price: 5000000,
      currency: 'USD',
      size: 'Two bedroom',
      description: 'External listing reviewed by the administrator.',
      sourceName: 'Verified property source',
      sourceUrl: 'https://properties.example.test/listing/34'
    })
  });
  assert.equal(externalProperty.response.status, 201);
  assert.equal(externalProperty.body.listing.countryCode, 'NG');
  assert.equal(externalProperty.body.listing.currency, 'NGN');
  assert.equal(externalProperty.body.matchedInvestors, 1);
  assert.equal(externalProperty.body.notifications[0].status, 'disabled');
  const publicListings = await jsonRequest(baseUrl, '/listings');
  const externalListing = publicListings.body.listings.find(item => item.external);
  assert.equal(externalListing.price, 5000000);
  assert.equal(externalListing.sourceVerified, true);
  assert.equal(externalListing.sourceUrl, 'https://properties.example.test/listing/34');

  const externalUkProperty = await jsonRequest(baseUrl, '/admin/external-property-listings', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      title: 'Reviewed UK apartment listing',
      type: 'sale',
      propertyType: 'Apartment',
      location: 'London',
      countryCode: 'GB',
      price: 250000,
      currency: 'NGN',
      description: 'Country determines the source currency.',
      sourceName: 'Verified international source',
      sourceUrl: 'https://properties.example.test/listing/uk-35'
    })
  });
  assert.equal(externalUkProperty.response.status, 201);
  assert.equal(externalUkProperty.body.listing.countryCode, 'GB');
  assert.equal(externalUkProperty.body.listing.currency, 'GBP');

  const legacyUsdProperty = await jsonRequest(baseUrl, '/admin/external-property-listings', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      title: 'Legacy USD property listing',
      type: 'sale',
      propertyType: 'Apartment',
      location: 'International location',
      price: 250000,
      currency: 'USD',
      description: 'Legacy currency-only request remains supported.',
      sourceName: 'Legacy property source',
      sourceUrl: 'https://properties.example.test/listing/usd-36'
    })
  });
  assert.equal(legacyUsdProperty.response.status, 201);
  assert.equal(legacyUsdProperty.body.listing.countryCode, null);
  assert.equal(legacyUsdProperty.body.listing.currency, 'USD');

  const interest = await jsonRequest(baseUrl, `/investment-opportunities/${external.body.opportunity.id}/interest`, {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({})
  });
  assert.equal(interest.response.status, 201);
  assert.match(interest.body.message, /No funds, investment, or payment/);
  const duplicateInterest = await jsonRequest(baseUrl, `/investment-opportunities/${external.body.opportunity.id}/interest`, {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({})
  });
  assert.equal(duplicateInterest.response.status, 409);

  const groupCreate = await jsonRequest(baseUrl, '/investor-groups', {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({
      name: 'Lagos Housing Investors',
      focus: 'Residential development',
      location: 'Lagos',
      description: 'Discuss opportunities and review proposals together.'
    })
  });
  assert.equal(groupCreate.response.status, 201);
  const groupId = groupCreate.body.group.id;
  assert.equal((await jsonRequest(baseUrl, `/investor-groups/${groupId}`)).response.status, 401);
  const missingGroup = await jsonRequest(baseUrl, '/investor-groups/999999', { token: investorToken });
  assert.equal(missingGroup.response.status, 404);
  assert.deepEqual(missingGroup.body, { message: 'Investor group not found.' });
  const emptyGroupDetails = await jsonRequest(baseUrl, `/investor-groups/${groupId}`, {
    token: investorToken
  });
  assert.equal(emptyGroupDetails.response.status, 200);
  assert.deepEqual(emptyGroupDetails.body.posts, []);
  assert.deepEqual(emptyGroupDetails.body.proposals, []);
  const ownerGroups = await jsonRequest(baseUrl, '/investor-groups', { token: investorToken });
  assert.equal(ownerGroups.response.status, 200);
  assert.equal(ownerGroups.body.groups.length, 1);
  assert.equal(ownerGroups.body.groups[0].id, groupId);
  assert.equal(ownerGroups.body.groups[0].member_count, 1);
  assert.equal(ownerGroups.body.groups[0].is_member, 1);
  const secondUserGroups = await jsonRequest(baseUrl, '/investor-groups', {
    token: secondRegistration.body.token
  });
  assert.equal(secondUserGroups.body.groups[0].is_member, 0);
  const privateGroup = await jsonRequest(baseUrl, `/investor-groups/${groupId}`, {
    token: secondRegistration.body.token
  });
  assert.equal(privateGroup.response.status, 403);
  const membership = await jsonRequest(baseUrl, `/investor-groups/${groupId}/join`, {
    method: 'POST',
    token: secondRegistration.body.token
  });
  assert.equal(membership.response.status, 201);
  const joinedUserGroups = await jsonRequest(baseUrl, '/investor-groups', {
    token: secondRegistration.body.token
  });
  assert.equal(joinedUserGroups.body.groups[0].member_count, 2);
  assert.equal(joinedUserGroups.body.groups[0].is_member, 1);
  const groupPost = await jsonRequest(baseUrl, `/investor-groups/${groupId}/posts`, {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({ body: 'Welcome to the group discussion.' })
  });
  assert.equal(groupPost.response.status, 201);
  const groupProposal = await jsonRequest(baseUrl, `/investor-groups/${groupId}/proposals`, {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({
      title: 'Review a housing proposal',
      description: 'Compare the submitted diligence documents.',
      amount: 5000000
    })
  });
  assert.equal(groupProposal.response.status, 201);
  const voteFailureDatabase = new Database(databasePath);
  try {
    voteFailureDatabase.exec(`
      CREATE TRIGGER reject_group_vote
      BEFORE INSERT ON investor_group_votes
      BEGIN
        SELECT RAISE(ABORT, 'characterization vote failure');
      END;
    `);
  } finally {
    voteFailureDatabase.close();
  }
  const failedVote = await jsonRequest(
    baseUrl,
    `/investor-group-proposals/${groupProposal.body.proposal.id}/vote`,
    {
      method: 'POST',
      token: investorToken,
      body: JSON.stringify({ vote: 'support' })
    }
  );
  assert.equal(failedVote.response.status, 500);
  const verifyFailedVote = new Database(databasePath);
  try {
    assert.equal(
      verifyFailedVote.prepare('SELECT COUNT(*) AS count FROM investor_group_votes WHERE proposal_id = ?')
        .get(groupProposal.body.proposal.id).count,
      0
    );
    verifyFailedVote.exec('DROP TRIGGER reject_group_vote');
  } finally {
    verifyFailedVote.close();
  }
  const vote = await jsonRequest(baseUrl, `/investor-group-proposals/${groupProposal.body.proposal.id}/vote`, {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({ vote: 'support' })
  });
  assert.equal(vote.response.status, 200);
  const secondVote = await jsonRequest(baseUrl, `/investor-group-proposals/${groupProposal.body.proposal.id}/vote`, {
    method: 'POST',
    token: secondRegistration.body.token,
    body: JSON.stringify({ vote: 'oppose' })
  });
  assert.equal(secondVote.response.status, 200);
  const groupDetails = await jsonRequest(baseUrl, `/investor-groups/${groupId}`, { token: investorToken });
  assert.equal(groupDetails.body.posts.length, 1);
  assert.equal(groupDetails.body.proposals[0].support_votes, 1);
  assert.equal(groupDetails.body.proposals[0].oppose_votes, 1);
  const closeVote = await jsonRequest(baseUrl, `/investor-group-proposals/${groupProposal.body.proposal.id}/close`, {
    method: 'POST',
    token: investorToken
  });
  assert.equal(closeVote.response.status, 200);
  assert.equal(closeVote.body.status, 'rejected');
  const closedVote = await jsonRequest(baseUrl, `/investor-group-proposals/${groupProposal.body.proposal.id}/vote`, {
    method: 'POST',
    token: secondRegistration.body.token,
    body: JSON.stringify({ vote: 'support' })
  });
  assert.equal(closedVote.response.status, 409);
  const approvedProposal = await jsonRequest(baseUrl, `/investor-groups/${groupId}/proposals`, {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({
      title: 'Approve a reviewed proposal',
      description: 'The majority supports proceeding to independent due diligence.',
      amount: 2000000
    })
  });
  for (const token of [investorToken, secondRegistration.body.token]) {
    const approvalVote = await jsonRequest(
      baseUrl,
      `/investor-group-proposals/${approvedProposal.body.proposal.id}/vote`,
      { method: 'POST', token, body: JSON.stringify({ vote: 'support' }) }
    );
    assert.equal(approvalVote.response.status, 200);
  }
  const approvedGroupProposal = await jsonRequest(
    baseUrl,
    `/investor-group-proposals/${approvedProposal.body.proposal.id}/close`,
    { method: 'POST', token: investorToken }
  );
  assert.equal(approvedGroupProposal.response.status, 200);
  assert.equal(approvedGroupProposal.body.status, 'approved');

  const cleanerListing = await jsonRequest(baseUrl, '/listings', {
    method: 'POST',
    token: secondRegistration.body.token,
    body: JSON.stringify({
      title: 'Residential cleaning provider',
      type: 'cleaning',
      propertyType: 'Cleaning service',
      location: 'Ikeja, Lagos',
      price: 0,
      description: 'Residential and move-in cleaning services.',
      owner: 'Test Cleaner',
      contact: '08012345678'
    })
  });
  assert.equal(cleanerListing.response.status, 201);
  const verifyCleaner = await jsonRequest(baseUrl, `/admin/listings/${cleanerListing.body.listing.id}/verify`, {
    method: 'POST',
    token: adminToken
  });
  assert.equal(verifyCleaner.response.status, 200);

  const savedListingFailureDatabase = new Database(databasePath);
  let inactiveListingId;
  try {
    const inactiveListing = savedListingFailureDatabase.prepare(`
      INSERT INTO listings (title, type, location, description, status, owner_id)
      VALUES (?, 'sale', ?, ?, 'pending', ?)
    `).run(
      'Inactive saved-listing fixture',
      'Isolated test location',
      'Listing must not be saveable before moderation.',
      registration.body.user.id
    );
    inactiveListingId = Number(inactiveListing.lastInsertRowid);
  } finally {
    savedListingFailureDatabase.close();
  }
  const invalidSavedListing = await jsonRequest(baseUrl, '/saved-listings/not-a-listing', {
    method: 'POST',
    token: investorToken
  });
  assert.equal(invalidSavedListing.response.status, 400);
  assert.deepEqual(invalidSavedListing.body, { message: 'A valid listing ID is required.' });
  const inactiveSavedListing = await jsonRequest(
    baseUrl,
    `/saved-listings/${inactiveListingId}`,
    { method: 'POST', token: investorToken }
  );
  assert.equal(inactiveSavedListing.response.status, 404);
  assert.deepEqual(inactiveSavedListing.body, { message: 'Listing not found.' });
  const cleanupSavedListingFixture = new Database(databasePath);
  try {
    cleanupSavedListingFixture.prepare('DELETE FROM listings WHERE id = ?').run(inactiveListingId);
  } finally {
    cleanupSavedListingFixture.close();
  }

  assert.equal((await jsonRequest(baseUrl, '/cleaning-requests')).response.status, 401);
  const emptyProviderRequests = await jsonRequest(baseUrl, '/cleaning-requests', {
    token: secondRegistration.body.token
  });
  assert.equal(emptyProviderRequests.response.status, 200);
  assert.deepEqual(emptyProviderRequests.body, { requests: [] });
  for (const requestedDate of ['9999-99-99', '9999-02-29', '9999-01-15extra']) {
    const invalidRequest = await jsonRequest(baseUrl, '/cleaning-requests', {
      method: 'POST',
      token: investorToken,
      body: JSON.stringify({
        listingId: Number(cleanerListing.body.listing.id),
        requestedDate,
        location: 'Ikeja, Lagos',
        details: 'Move-in clean.'
      })
    });
    assert.equal(invalidRequest.response.status, 400);
  }
  const serviceRequest = await jsonRequest(baseUrl, '/cleaning-requests', {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({
      listingId: Number(cleanerListing.body.listing.id),
      requestedDate: '2030-01-15',
      location: 'Ikeja, Lagos',
      details: 'Move-in clean for a two-bedroom apartment.'
    })
  });
  assert.equal(serviceRequest.response.status, 201);
  assert.match(serviceRequest.body.message, /No booking or payment was made/);

  const enquiry = await jsonRequest(baseUrl, '/messages', {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({
      listingId: Number(cleanerListing.body.listing.id),
      message: 'Are you available for a move-in clean next week?'
    })
  });
  assert.equal(enquiry.response.status, 201);
  const sentEnquiries = await jsonRequest(baseUrl, '/messages', { token: investorToken });
  assert.equal(sentEnquiries.body.messages.length, 1);
  assert.equal(sentEnquiries.body.messages[0].direction, 'sent');
  assert.equal(sentEnquiries.body.messages[0].status, 'new');
  assert.equal(sentEnquiries.body.messages[0].senderEmail, 'investor@propinet.test');
  const receivedEnquiries = await jsonRequest(baseUrl, '/messages', { token: secondRegistration.body.token });
  assert.equal(receivedEnquiries.body.messages.length, 1);
  assert.equal(receivedEnquiries.body.messages[0].direction, 'received');
  assert.equal(receivedEnquiries.body.messages[0].message, 'Are you available for a move-in clean next week?');
  const unauthorizedStatus = await jsonRequest(baseUrl, `/messages/${enquiry.body.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: JSON.stringify({ status: 'responded' })
  });
  assert.equal(unauthorizedStatus.response.status, 404);
  const responded = await jsonRequest(baseUrl, `/messages/${enquiry.body.id}`, {
    method: 'PATCH',
    token: secondRegistration.body.token,
    body: JSON.stringify({ status: 'responded' })
  });
  assert.equal(responded.response.status, 200);
  const updatedEnquiry = await jsonRequest(baseUrl, '/messages', { token: investorToken });
  assert.equal(updatedEnquiry.body.messages[0].status, 'responded');

  const myRequests = await jsonRequest(baseUrl, '/cleaning-requests', { token: investorToken });
  assert.equal(myRequests.body.requests.length, 1);
  const providerRequests = await jsonRequest(baseUrl, '/cleaning-requests', {
    token: secondRegistration.body.token
  });
  assert.equal(providerRequests.body.requests.length, 1);
  const acknowledge = await jsonRequest(baseUrl, `/cleaning-requests/${serviceRequest.body.request.id}`, {
    method: 'PATCH',
    token: secondRegistration.body.token,
    body: JSON.stringify({ status: 'acknowledged' })
  });
  assert.equal(acknowledge.response.status, 200);
  const updatedRequests = await jsonRequest(baseUrl, '/cleaning-requests', { token: investorToken });
  assert.equal(updatedRequests.body.requests[0].status, 'acknowledged');

  const submittedReport = await jsonRequest(baseUrl, '/reports', {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({
      listingId: null,
      listingTitle: 'General concern',
      reason: 'Inaccurate information',
      email: 'investor@propinet.test'
    })
  });
  assert.equal(submittedReport.response.status, 201);
  let reportDashboard = await jsonRequest(baseUrl, '/admin/dashboard', { token: adminToken });
  let savedReport = reportDashboard.body.reports.find(report => report.id === submittedReport.body.id);
  assert.equal(savedReport.status, 'new');
  assert.equal(reportDashboard.body.stats.pendingReports, 1);
  const unauthorizedReportReview = await jsonRequest(baseUrl, `/admin/reports/${submittedReport.body.id}/review`, {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({ status: 'reviewed', notes: '' })
  });
  assert.equal(unauthorizedReportReview.response.status, 403);
  const reportFailureDatabase = new Database(databasePath);
  try {
    reportFailureDatabase.exec(`
      CREATE TRIGGER reject_report_audit
      BEFORE INSERT ON admin_audit_log
      WHEN NEW.action = 'report_reviewed'
      BEGIN
        SELECT RAISE(ABORT, 'characterization report audit failure');
      END;
    `);
  } finally {
    reportFailureDatabase.close();
  }
  const failedReportReview = await jsonRequest(baseUrl, `/admin/reports/${submittedReport.body.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ status: 'reviewed', notes: 'Characterize rollback.' })
  });
  assert.equal(failedReportReview.response.status, 500);
  const verifyFailedReportReview = new Database(databasePath);
  try {
    assert.equal(
      verifyFailedReportReview.prepare('SELECT status FROM reports WHERE id = ?')
        .get(submittedReport.body.id).status,
      'new'
    );
    verifyFailedReportReview.exec('DROP TRIGGER reject_report_audit');
  } finally {
    verifyFailedReportReview.close();
  }
  const markReportReviewed = await jsonRequest(baseUrl, `/admin/reports/${submittedReport.body.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ status: 'reviewed', notes: 'Checked the report details.' })
  });
  assert.equal(markReportReviewed.response.status, 200);
  reportDashboard = await jsonRequest(baseUrl, '/admin/dashboard', { token: adminToken });
  savedReport = reportDashboard.body.reports.find(report => report.id === submittedReport.body.id);
  assert.equal(savedReport.status, 'reviewed');
  assert.equal(savedReport.reviewedByName, 'System Administrator');
  assert.ok(savedReport.reviewed_at);
  assert.equal(savedReport.review_notes, 'Checked the report details.');
  const missingResolutionNote = await jsonRequest(baseUrl, `/admin/reports/${submittedReport.body.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ status: 'resolved', notes: '  ' })
  });
  assert.equal(missingResolutionNote.response.status, 400);
  const resolveReport = await jsonRequest(baseUrl, `/admin/reports/${submittedReport.body.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ status: 'resolved', notes: 'Corrected the listing information.' })
  });
  assert.equal(resolveReport.response.status, 200);
  reportDashboard = await jsonRequest(baseUrl, '/admin/dashboard', { token: adminToken });
  savedReport = reportDashboard.body.reports.find(report => report.id === submittedReport.body.id);
  assert.equal(savedReport.status, 'resolved');
  assert.ok(savedReport.resolved_at);
  assert.equal(savedReport.resolution_notes, 'Corrected the listing information.');
  assert.equal(reportDashboard.body.stats.pendingReports, 0);
  const repeatedResolution = await jsonRequest(baseUrl, `/admin/reports/${submittedReport.body.id}/review`, {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({ status: 'resolved', notes: 'Repeated resolution.' })
  });
  assert.equal(repeatedResolution.response.status, 409);

  const mechanicListing = await jsonRequest(baseUrl, '/listings', {
    method: 'POST',
    token: investorToken,
    body: JSON.stringify({
      title: 'Mobile equipment technician',
      type: 'mechanic',
      propertyType: 'Mechanic / technician',
      location: 'Lagos',
      price: 0,
      description: 'Heavy machinery diagnostics and scheduled maintenance.',
      owner: 'Test Technician',
      contact: '08012345678'
    })
  });
  assert.equal(mechanicListing.response.status, 201);
  const sampleVerificationDatabase = new Database(databasePath);
  let sampleListingId;
  try {
    const sampleListing = sampleVerificationDatabase.prepare(`
      INSERT INTO listings (title, type, location, description, status, is_sample)
      VALUES (?, 'sale', ?, ?, 'pending', 1)
    `).run(
      'Sample verification fixture',
      'Isolated test location',
      'Sample listings cannot be verified.'
    );
    sampleListingId = Number(sampleListing.lastInsertRowid);
  } finally {
    sampleVerificationDatabase.close();
  }
  const sampleVerification = await jsonRequest(
    baseUrl,
    `/admin/listings/${sampleListingId}/verify`,
    { method: 'POST', token: adminToken }
  );
  assert.equal(sampleVerification.response.status, 400);
  assert.deepEqual(sampleVerification.body, {
    message: 'Illustrative sample listings cannot be verified.'
  });
  const cleanupSampleListing = new Database(databasePath);
  try {
    assert.deepEqual(
      cleanupSampleListing.prepare('SELECT status, is_verified FROM listings WHERE id = ?')
        .get(sampleListingId),
      { status: 'pending', is_verified: 0 }
    );
    cleanupSampleListing.prepare('DELETE FROM listings WHERE id = ?').run(sampleListingId);
  } finally {
    cleanupSampleListing.close();
  }
  const invalidExternal = await jsonRequest(baseUrl, '/admin/external-investment-opportunities', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      title: 'Insecure source',
      description: 'Not accepted',
      location: 'Lagos',
      investmentType: 'equity',
      minimumInvestment: 1000,
      riskDisclosure: 'Risk',
      sourceName: 'Unsecured',
      sourceUrl: 'http://example.test/offer'
    })
  });
  assert.equal(invalidExternal.response.status, 400);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const invalidLogin = await jsonRequest(baseUrl, '/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'throttled-login@propinet.test', password: 'incorrect-password' })
    });
    assert.equal(invalidLogin.response.status, 401);
  }
  const limitedLogin = await jsonRequest(baseUrl, '/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'throttled-login@propinet.test', password: 'incorrect-password' })
  });
  assert.equal(limitedLogin.response.status, 429);
  assert.equal(limitedLogin.response.headers.get('retry-after'), '900');

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const invalidRegistration = await jsonRequest(baseUrl, '/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Invalid Role',
        email: `invalid-role-${attempt}@propinet.test`,
        password: 'strong-test-password',
        role: 'unsupported'
      })
    });
    assert.equal(invalidRegistration.response.status, 400);
  }
  const limitedRegistration = await jsonRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Rate Limited',
      email: 'rate-limited@propinet.test',
      password: 'strong-test-password',
      role: 'buyer'
    })
  });
  assert.equal(limitedRegistration.response.status, 429);

  const memberToken = secondRegistration.body.token;
  const adminEndpoints = [
    ['GET', '/admin/dashboard'],
    ['POST', '/admin/reports/1/review'],
    ['DELETE', '/admin/users/1'],
    ['POST', '/admin/listings/1/verify'],
    ['POST', '/admin/listings/1/remove'],
    ['POST', '/admin/investment-orders/1/review'],
    ['POST', '/admin/investment-opportunities/1/verify'],
    ['POST', '/admin/external-investment-opportunities'],
    ['POST', '/admin/external-property-listings'],
    ['GET', '/admin/monetization'],
    ['PUT', '/admin/monetization/config'],
    ['POST', '/admin/monetization/charges'],
    ['POST', '/admin/monetization/campaigns/1/review'],
    ['POST', '/admin/monetization/campaigns/1/cancel'],
    ['POST', '/admin/monetization/advertisements/1/cancel'],
    ['POST', '/admin/monetization/subscriptions/1/cancel']
  ];
  for (const [method, endpoint] of adminEndpoints) {
    const result = await jsonRequest(baseUrl, endpoint, {
      method,
      token: memberToken,
      body: method === 'GET' ? undefined : JSON.stringify({})
    });
    assert.equal(result.response.status, 403, `${method} ${endpoint} must reject ordinary users`);
    assert.equal(result.body.message, 'Admin access required.');
  }

  const parallelLogin = await jsonRequest(baseUrl, '/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'member@propinet.test',
      password: 'strong-test-password'
    })
  });
  assert.equal(parallelLogin.response.status, 200);
  const unauthorizedLogout = await jsonRequest(baseUrl, '/auth/logout', { method: 'POST' });
  assert.equal(unauthorizedLogout.response.status, 401);
  const logout = await jsonRequest(baseUrl, '/auth/logout', {
    method: 'POST',
    token: memberToken
  });
  assert.equal(logout.response.status, 200);
  const revokedSession = await jsonRequest(baseUrl, '/auth/me', { token: memberToken });
  assert.equal(revokedSession.response.status, 401);
  const revokedParallelSession = await jsonRequest(baseUrl, '/auth/me', { token: parallelLogin.body.token });
  assert.equal(revokedParallelSession.response.status, 401);
  const relogin = await jsonRequest(baseUrl, '/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      email: 'member@propinet.test',
      password: 'strong-test-password'
    })
  });
  assert.equal(relogin.response.status, 200);
  const activeSession = await jsonRequest(baseUrl, '/auth/me', { token: relogin.body.token });
  assert.equal(activeSession.response.status, 200);

  const database = new Database(databasePath);
  try {
    database.exec('ALTER TABLE investor_groups RENAME TO investor_groups_unavailable');
  } finally {
    database.close();
  }
  const failedInvestorGroups = await jsonRequest(baseUrl, '/investor-groups', { token: investorToken });
  assert.equal(failedInvestorGroups.response.status, 500);
  assert.deepEqual(failedInvestorGroups.body, { message: 'Internal server error.' });
  const restoreDatabase = new Database(databasePath);
  try {
    restoreDatabase.exec('ALTER TABLE investor_groups_unavailable RENAME TO investor_groups');
  } finally {
    restoreDatabase.close();
  }
  const brokenGroupDetailsDatabase = new Database(databasePath);
  try {
    brokenGroupDetailsDatabase.exec('ALTER TABLE investor_group_posts RENAME TO investor_group_posts_unavailable');
  } finally {
    brokenGroupDetailsDatabase.close();
  }
  const failedGroupDetails = await jsonRequest(baseUrl, `/investor-groups/${groupId}`, {
    token: investorToken
  });
  assert.equal(failedGroupDetails.response.status, 500);
  assert.deepEqual(failedGroupDetails.body, { message: 'Internal server error.' });
  const restoredGroupDetailsDatabase = new Database(databasePath);
  try {
    restoredGroupDetailsDatabase.exec('ALTER TABLE investor_group_posts_unavailable RENAME TO investor_group_posts');
  } finally {
    restoredGroupDetailsDatabase.close();
  }

  const savedCleaner = await jsonRequest(baseUrl, `/saved-listings/${cleanerListing.body.listing.id}`, {
    method: 'POST',
    token: investorToken
  });
  assert.equal(savedCleaner.response.status, 201);
  assert.deepEqual(savedCleaner.body, { saved: true, message: 'Listing saved.' });
  const unsavedCleaner = await jsonRequest(baseUrl, `/saved-listings/${cleanerListing.body.listing.id}`, {
    method: 'POST',
    token: investorToken
  });
  assert.equal(unsavedCleaner.response.status, 200);
  assert.deepEqual(unsavedCleaner.body, {
    saved: false,
    message: 'Listing removed from saved items.'
  });
  const savedCleanerList = await jsonRequest(baseUrl, '/saved-listings', { token: investorToken });
  assert.deepEqual(savedCleanerList.body, { listings: [] });

  const removeMechanicListing = await jsonRequest(
    baseUrl,
    `/admin/listings/${mechanicListing.body.listing.id}/remove`,
    { method: 'POST', token: adminToken }
  );
  assert.equal(removeMechanicListing.response.status, 200);
  assert.deepEqual(removeMechanicListing.body, { message: 'Listing removed.' });
  const removeMissingListing = await jsonRequest(baseUrl, '/admin/listings/999999999/remove', {
    method: 'POST',
    token: adminToken
  });
  assert.equal(removeMissingListing.response.status, 404);
  assert.deepEqual(removeMissingListing.body, { message: 'Listing not found.' });
  const activeListingsAfterRemoval = await jsonRequest(baseUrl, '/listings');
  assert.equal(
    activeListingsAfterRemoval.body.listings.some(
      listing => listing.id === mechanicListing.body.listing.id
    ),
    false
  );
  const removedListingDetail = await jsonRequest(
    baseUrl,
    `/listings/${mechanicListing.body.listing.id}`
  );
  assert.equal(removedListingDetail.response.status, 404);

  const invalidUserRemoval = await jsonRequest(baseUrl, '/admin/users/not-a-user', {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(invalidUserRemoval.response.status, 400);
  assert.deepEqual(invalidUserRemoval.body, { message: 'A valid user ID is required.' });
  const missingUserRemoval = await jsonRequest(baseUrl, '/admin/users/999999999', {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(missingUserRemoval.response.status, 404);
  assert.deepEqual(missingUserRemoval.body, { message: 'User not found.' });
  const selfRemoval = await jsonRequest(baseUrl, `/admin/users/${adminLogin.body.user.id}`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(selfRemoval.response.status, 400);
  assert.deepEqual(selfRemoval.body, {
    message: 'You cannot remove your own administrator account.'
  });
  const soleAdministratorDatabase = new Database(databasePath);
  try {
    assert.equal(
      soleAdministratorDatabase.prepare('SELECT COUNT(*) AS total FROM users WHERE is_admin = 1').get().total,
      1
    );
    assert.ok(
      soleAdministratorDatabase.prepare('SELECT id FROM users WHERE id = ?').get(adminLogin.body.user.id),
      'The sole administrator must remain after the protected removal request.'
    );
  } finally {
    soleAdministratorDatabase.close();
  }

  const removalFixtureDatabase = new Database(databasePath);
  let removableUserId;
  try {
    const removableUser = removalFixtureDatabase.prepare(`
      INSERT INTO users (name, email, password_hash, role)
      VALUES (?, ?, ?, ?)
    `).run('Removal fixture', 'removal-fixture@propinet.test', 'unused-test-hash', 'buyer');
    removableUserId = Number(removableUser.lastInsertRowid);
  } finally {
    removalFixtureDatabase.close();
  }
  const removedUser = await jsonRequest(baseUrl, `/admin/users/${removableUserId}`, {
    method: 'DELETE',
    token: adminToken
  });
  assert.equal(removedUser.response.status, 200);
  assert.deepEqual(removedUser.body, { message: 'User removed.' });
  const verifyRemovalDatabase = new Database(databasePath);
  try {
    assert.equal(
      verifyRemovalDatabase.prepare('SELECT id FROM users WHERE id = ?').get(removableUserId),
      undefined
    );
    assert.deepEqual(
      verifyRemovalDatabase.prepare(`
        SELECT action, details FROM admin_audit_log
        WHERE action = 'user_removed'
      `).get(),
      { action: 'user_removed', details: JSON.stringify({ userId: removableUserId }) }
    );
    assert.equal(
      verifyRemovalDatabase.prepare(`
        SELECT status FROM listings WHERE id = ?
      `).get(mechanicListing.body.listing.id).status,
      'removed'
    );
    assert.deepEqual(
      verifyRemovalDatabase.prepare(`
        SELECT action, details FROM admin_audit_log
        WHERE action = 'listing_removed'
      `).get(),
      {
        action: 'listing_removed',
        details: JSON.stringify({ listingId: mechanicListing.body.listing.id })
      }
    );
  } finally {
    verifyRemovalDatabase.close();
  }
});
