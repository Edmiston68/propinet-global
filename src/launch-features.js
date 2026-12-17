const { isProductionEnvironment } = require('./runtime-environment');

const FEATURE_NAMES = {
  authentication: 'AUTHENTICATION_ENABLED',
  marketplace: 'MARKETPLACE_ENABLED',
  enquiries: 'ENQUIRIES_ENABLED'
};

const parseFlag = (environment, name) => {
  const value = String(environment[name] || '').trim().toLowerCase();
  if (!value) return !isProductionEnvironment(environment);
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} must be true or false.`);
};

const getLaunchFeatures = (environment = process.env) => Object.fromEntries(
  Object.entries(FEATURE_NAMES).map(([feature, variable]) => [
    feature,
    parseFlag(environment, variable)
  ])
);

const featuresForRequest = request => {
  const path = String(request.originalUrl || '').split('?', 1)[0].toLowerCase();
  const method = String(request.method || 'GET').toUpperCase();
  if (path.startsWith('/api/auth/')) return ['authentication'];
  if (
    path === '/api/health'
    || path === '/api/launch-config'
    || path === '/api/ready'
    || path === '/api/monetization/catalog'
    || path.startsWith('/api/monetization/webhooks/')
  ) {
    return [];
  }
  if (!path.startsWith('/api/')) return [];
  if (path.startsWith('/api/messages')) return ['enquiries', 'authentication'];
  const publicMarketplaceRead = method === 'GET' && (
    path === '/api/listings'
    || path.startsWith('/api/listings/')
    || path === '/api/investment-opportunities'
    || path.startsWith('/api/investment-opportunities/')
    || path === '/api/monetization/advertisements'
  );
  return publicMarketplaceRead
    ? ['marketplace']
    : ['marketplace', 'authentication'];
};

const featureForRequest = request => featuresForRequest(request)[0] || null;

const createLaunchFeatureGate = (environment = process.env) => {
  const features = getLaunchFeatures(environment);
  return (request, response, next) => {
    const disabledFeature = featuresForRequest(request).find(feature => !features[feature]);
    if (!disabledFeature) {
      next();
      return;
    }
    response.status(503).json({
      message: `${disabledFeature[0].toUpperCase()}${disabledFeature.slice(1)} is temporarily unavailable during production verification.`,
      feature: disabledFeature
    });
  };
};

module.exports = {
  FEATURE_NAMES,
  createLaunchFeatureGate,
  featureForRequest,
  featuresForRequest,
  getLaunchFeatures
};
