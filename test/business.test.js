const assert = require('node:assert/strict');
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
  const serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(port),
      DATABASE_PATH: path.join(directory, 'nested', 'data', 'test.sqlite'),
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      TWILIO_ACCOUNT_SID: '',
      TWILIO_AUTH_TOKEN: '',
      TWILIO_FROM_NUMBER: ''
    },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let serverErrors = '';
  serverProcess.stderr.setEncoding('utf8');
  serverProcess.stderr.on('data', chunk => { serverErrors += chunk; });
  t.after(async () => {
    if (serverProcess.exitCode === null) {
      serverProcess.kill('SIGTERM');
      await Promise.race([once(serverProcess, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  let ready = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (serverProcess.exitCode !== null) break;
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      ready = response.ok;
      if (ready) break;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  assert.equal(ready, true, `API server did not start: ${serverErrors}`);

  const registration = await jsonRequest(baseUrl, '/auth/register', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Test Investor',
      email: 'investor@propinet.test',
      password: 'strong-test-password',
      role: 'investor'
    })
  });
  assert.equal(registration.response.status, 201);
  const investorToken = registration.body.token;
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

  const externalProperty = await jsonRequest(baseUrl, '/admin/external-property-listings', {
    method: 'POST',
    token: adminToken,
    body: JSON.stringify({
      title: 'Reviewed apartment listing',
      type: 'sale',
      propertyType: 'Apartment',
      location: 'Lagos Mainland',
      price: 5000000,
      currency: 'NGN',
      size: 'Two bedroom',
      description: 'External listing reviewed by the administrator.',
      sourceName: 'Verified property source',
      sourceUrl: 'https://properties.example.test/listing/34'
    })
  });
  assert.equal(externalProperty.response.status, 201);
  assert.equal(externalProperty.body.matchedInvestors, 1);
  assert.equal(externalProperty.body.notifications[0].status, 'disabled');
  const publicListings = await jsonRequest(baseUrl, '/listings');
  const externalListing = publicListings.body.listings.find(item => item.external);
  assert.equal(externalListing.price, 5000000);
  assert.equal(externalListing.sourceVerified, true);
  assert.equal(externalListing.sourceUrl, 'https://properties.example.test/listing/34');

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
  const privateGroup = await jsonRequest(baseUrl, `/investor-groups/${groupId}`, {
    token: secondRegistration.body.token
  });
  assert.equal(privateGroup.response.status, 403);
  const membership = await jsonRequest(baseUrl, `/investor-groups/${groupId}/join`, {
    method: 'POST',
    token: secondRegistration.body.token
  });
  assert.equal(membership.response.status, 201);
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
});
