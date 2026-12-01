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

const featureForRequest = request => {
  const path = String(request.originalUrl || '').split('?', 1)[0].toLowerCase();
  if (path.startsWith('/api/auth/')) return 'authentication';
  if (
    path.startsWith('/api/listings')
    || path.startsWith('/api/saved-listings')
    || path.startsWith('/api/reports')
    || path.startsWith('/api/admin/listings')
    || path.startsWith('/api/admin/reports')
    || path.startsWith('/api/admin/external-property-listings')
  ) {
    return 'marketplace';
  }
  if (path.startsWith('/api/messages')) return 'enquiries';
  return null;
};

const createLaunchFeatureGate = (environment = process.env) => {
  const features = getLaunchFeatures(environment);
  return (request, response, next) => {
    const feature = featureForRequest(request);
    if (!feature || features[feature]) {
      next();
      return;
    }
    response.status(503).json({
      message: `${feature[0].toUpperCase()}${feature.slice(1)} is temporarily unavailable during production verification.`,
      feature
    });
  };
};

module.exports = {
  FEATURE_NAMES,
  createLaunchFeatureGate,
  featureForRequest,
  getLaunchFeatures
};
