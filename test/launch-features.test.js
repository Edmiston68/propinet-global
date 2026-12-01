const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  createLaunchFeatureGate,
  featureForRequest,
  getLaunchFeatures
} = require('../src/launch-features');

const productionEnvironment = {
  NODE_ENV: 'production'
};

test('production launch features fail closed until explicitly enabled', () => {
  assert.deepEqual(getLaunchFeatures(productionEnvironment), {
    authentication: false,
    marketplace: false,
    enquiries: false
  });
  assert.deepEqual(getLaunchFeatures({
    ...productionEnvironment,
    AUTHENTICATION_ENABLED: 'true',
    MARKETPLACE_ENABLED: 'true',
    ENQUIRIES_ENABLED: 'true'
  }), {
    authentication: true,
    marketplace: true,
    enquiries: true
  });
  assert.throws(
    () => getLaunchFeatures({ ...productionEnvironment, AUTHENTICATION_ENABLED: 'enabled' }),
    /must be true or false/
  );
});

test('local development retains existing feature behavior', () => {
  assert.deepEqual(getLaunchFeatures({
    NODE_ENV: 'development',
    PROPINET_LOCAL_DEVELOPMENT: 'true',
    HOST: '127.0.0.1'
  }), {
    authentication: true,
    marketplace: true,
    enquiries: true
  });
});

test('launch gate maps controlled routes and blocks only disabled feature areas', () => {
  assert.equal(featureForRequest({ originalUrl: '/api/auth/login' }), 'authentication');
  assert.equal(featureForRequest({ originalUrl: '/api/listings?page=1' }), 'marketplace');
  assert.equal(featureForRequest({ originalUrl: '/api/messages/4' }), 'enquiries');
  assert.equal(featureForRequest({ originalUrl: '/API/LISTINGS?sort=latest' }), 'marketplace');
  assert.equal(featureForRequest({ originalUrl: '/api/AUTH/register?source=web' }), 'authentication');
  assert.equal(featureForRequest({ originalUrl: '/API/MESSAGES?status=new' }), 'enquiries');
  assert.equal(featureForRequest({ originalUrl: '/api/health' }), null);

  const calls = [];
  const gate = createLaunchFeatureGate(productionEnvironment);
  gate(
    { originalUrl: '/api/auth/login' },
    {
      status(code) {
        calls.push(code);
        return this;
      },
      json(body) {
        calls.push(body);
      }
    },
    () => calls.push('next')
  );
  assert.deepEqual(calls, [
    503,
    {
      message: 'Authentication is temporarily unavailable during production verification.',
      feature: 'authentication'
    }
  ]);
});

test('disabled gates block canonical and mixed-case production routes', () => {
  const routes = [
    {
      feature: 'authentication',
      paths: ['/api/auth/register', '/api/AUTH/register']
    },
    {
      feature: 'marketplace',
      paths: ['/api/listings', '/API/LISTINGS']
    },
    {
      feature: 'enquiries',
      paths: ['/api/messages', '/API/MESSAGES']
    }
  ];

  for (const { feature, paths } of routes) {
    const gate = createLaunchFeatureGate(productionEnvironment);
    for (const originalUrl of paths) {
      const calls = [];
      gate(
        { originalUrl },
        {
          status(code) {
            calls.push(code);
            return this;
          },
          json(body) {
            calls.push(body);
          }
        },
        () => calls.push('next')
      );
      assert.equal(calls[0], 503, `${originalUrl} must remain disabled`);
      assert.equal(calls[1].feature, feature);
      assert.equal(calls.includes('next'), false);
    }
  }
});

test('each feature gate can be enabled independently without opening the others', () => {
  const routeByFeature = {
    authentication: '/API/AUTH/register?source=test',
    marketplace: '/API/LISTINGS?sort=test',
    enquiries: '/API/MESSAGES?status=test'
  };

  for (const enabledFeature of Object.keys(routeByFeature)) {
    const environment = {
      ...productionEnvironment,
      AUTHENTICATION_ENABLED: String(enabledFeature === 'authentication'),
      MARKETPLACE_ENABLED: String(enabledFeature === 'marketplace'),
      ENQUIRIES_ENABLED: String(enabledFeature === 'enquiries')
    };
    const gate = createLaunchFeatureGate(environment);

    for (const [feature, originalUrl] of Object.entries(routeByFeature)) {
      const calls = [];
      gate(
        { originalUrl },
        {
          status(code) {
            calls.push(code);
            return this;
          },
          json(body) {
            calls.push(body);
          }
        },
        () => calls.push('next')
      );
      if (feature === enabledFeature) {
        assert.deepEqual(calls, ['next'], `${feature} should be enabled independently`);
      } else {
        assert.equal(calls[0], 503, `${feature} should remain disabled`);
        assert.equal(calls[1].feature, feature);
      }
    }
  }
});

test('query strings remain ignored and unrelated routes are not gated', () => {
  for (const originalUrl of [
    '/api/health',
    '/API/HEALTH?probe=true',
    '/api/launch-config?view=full',
    '/unrelated/API/LISTINGS'
  ]) {
    assert.equal(featureForRequest({ originalUrl }), null);
  }
  assert.equal(
    featureForRequest({ originalUrl: '/api/listings?next=/api/AUTH/register' }),
    'marketplace'
  );
});
