const assert = require('node:assert/strict');
const { test, describe } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtimeEnvironment = require('../src/runtime-environment');
const { parseAllowedOrigins } = require('../src/origins');

const localDevelopment = (environment = {}) => ({
  ...environment,
  PROPINET_LOCAL_DEVELOPMENT: 'true',
  HOST: '127.0.0.1'
});
const isDevelopmentEnvironment = environment => (
  runtimeEnvironment.isDevelopmentEnvironment(localDevelopment(environment))
);
const isProductionEnvironment = environment => (
  runtimeEnvironment.isProductionEnvironment(localDevelopment(environment))
);
const validateAdminBootstrapEnvironment = environment => (
  runtimeEnvironment.validateAdminBootstrapEnvironment(localDevelopment(environment))
);
const validateJwtSecretEnvironment = environment => (
  runtimeEnvironment.validateJwtSecretEnvironment(localDevelopment(environment))
);

const validJwtSecret = 'a-valid-production-secret-with-at-least-32-characters';
const allDeploymentMarkers = [
  { NETLIFY: 'true' },
  { VERCEL: '1' },
  { VERCEL: 'true' },
  { AWS_LAMBDA_FUNCTION_NAME: 'lambda-func' },
  { AWS_EXECUTION_ENV: 'AWS_Lambda_nodejs24.x' },
  { ECS_CONTAINER_METADATA_URI: 'http://169.254.170.2/v3' },
  { ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4' },
  { K_SERVICE: 'cloud-run-service' },
  { DYNO: 'web.1' },
  { RENDER: 'any-value' },
  { FLY_APP_NAME: 'fly-app' },
  { RAILWAY_ENVIRONMENT: 'production' },
  { WEBSITE_INSTANCE_ID: 'instance-123' },
  { DIGITALOCEAN_APP_PLATFORM: 'true' }
];

test('staging blueprint preserves the single-instance and deployment authorization safeguards', () => {
  const blueprint = fs.readFileSync(path.join(__dirname, '..', 'deployment', 'render.staging.template.yaml'), 'utf8');
  for (const setting of [
    /^    plan: "0\.5c-512mb"$/m,
    /^    region: frankfurt$/m,
    /^    branch: "release\/staging-2026-12-01"$/m,
    /^    autoDeployTrigger: "off"$/m,
    /^    numInstances: 1$/m,
    /^    dockerfilePath: \.\/Dockerfile$/m,
    /^    dockerContext: \.$/m,
    /^    healthCheckPath: \/api\/ready$/m,
    /^      mountPath: \/app\/data$/m,
    /^      sizeGB: 1$/m
  ]) assert.match(blueprint, setting);
  assert.match(blueprint, /Gate 11 is closed/);
  assert.match(blueprint, /- key: REQUIRED_SQLITE_MOUNT_PATH\n\s+value: \/app\/data/);
  for (const key of ['AUTHENTICATION_ENABLED', 'MARKETPLACE_ENABLED', 'ENQUIRIES_ENABLED', 'PAYMENTS_ENABLED', 'PAYMENTS_COMPLIANCE_APPROVED', 'PAYMENTS_VERIFICATION_TESTED', 'INVESTMENT_FEES_COMPLIANCE_APPROVED']) {
    assert.match(blueprint, new RegExp(`- key: ${key}\\n\\s+value: "false"`));
  }
  assert.doesNotMatch(blueprint, /^\s*(rootDir|databases|scaling|domains):/m);
});

test('Docker runtime source files can load authentication', t => {
  const root = path.resolve(__dirname, '..');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-docker-sources-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(directory, 'src'));
  const dockerfile = fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /^ENV NODE_ENV=production$/m);
  assert.match(dockerfile, /^CMD \["node", "server\.js"\]$/m);
  const copy = dockerfile.split('\n').find(line => line.startsWith('COPY --chown=node:node src/'));
  assert.ok(copy, 'Dockerfile must explicitly copy runtime source files');
  assert.match(copy, /src\/staging-email-isolation\.js/);
  for (const source of copy.match(/src\/[\w.-]+\.js/g) || []) {
    fs.copyFileSync(path.join(root, source), path.join(directory, source));
  }
  const script = `
    const Module = require('node:module');
    const originalLoad = Module._load;
    Module._load = function(request, parent, isMain) {
      if (request === './db' && parent.filename.endsWith('/src/auth.js')) return {};
      return originalLoad.call(this, request, parent, isMain);
    };
    require(${JSON.stringify(path.join(directory, 'src', 'auth.js'))});
  `;
  const result = spawnSync(process.execPath, ['-e', script], {
    env: {
      NODE_PATH: path.join(root, 'node_modules'),
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1'
    },
    encoding: 'utf8',
    timeout: 10000
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

test('production startup rejects insecure security configuration before opening the database', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'propinet-security-startup-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = path.join(directory, 'db', 'test.sqlite');
  const environment = {
    NODE_ENV: 'production',
    DATABASE_BACKEND: 'sqlite',
    DATABASE_PATH: database,
    JWT_SECRET: validJwtSecret,
    ADMIN_EMAIL: 'secure-admin@propinet.test',
    ADMIN_PASSWORD: 'synthetic-admin-password-for-tests',
    CORS_ORIGIN: 'https://propinet.example',
    RESEND_API_KEY: 'test-resend-key',
    EMAIL_FROM: 'notifications@propinet.test',
    TWILIO_ACCOUNT_SID: 'test-twilio-sid',
    TWILIO_AUTH_TOKEN: 'test-twilio-token',
    TWILIO_FROM_NUMBER: '+15555550123'
  };
  for (const [invalid, message] of [
    [{ JWT_SECRET: 'x'.repeat(32) }, /JWT_SECRET/],
    [{ CORS_ORIGIN: 'https://localhost' }, /CORS_ORIGIN/],
    [{ ADMIN_PASSWORD: ' '.repeat(12) }, /ADMIN_PASSWORD/],
    [{ ADMIN_PASSWORD: `${'a'.repeat(1024)}b` }, /ADMIN_PASSWORD/],
    [{ TRUST_PROXY: 'true' }, /TRUST_PROXY/]
  ]) {
    const result = spawnSync(process.execPath, ['server.js'], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...environment, ...invalid },
      encoding: 'utf8',
      timeout: 10000
    });
    assert.ifError(result.error);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.equal(fs.existsSync(database), false);
  }
});

describe('Environment Classification', () => {
  test('ambiguous development classification fails closed without an explicit local opt-in', () => {
    const environment = { NODE_ENV: 'development' };
    assert.equal(runtimeEnvironment.isDevelopmentEnvironment(environment), false);
    assert.equal(runtimeEnvironment.isProductionEnvironment(environment), true);
    assert.throws(
      () => runtimeEnvironment.validateJwtSecretEnvironment(environment),
      /explicit JWT_SECRET/
    );
    assert.equal(isDevelopmentEnvironment(environment), true);
  });

  test('development credentials require an explicit loopback bind host', () => {
    for (const host of ['', '0.0.0.0', '192.168.1.10', '::']) {
      const environment = {
        NODE_ENV: 'development',
        PROPINET_LOCAL_DEVELOPMENT: 'true',
        ...(host ? { HOST: host } : {})
      };
      assert.equal(runtimeEnvironment.isDevelopmentEnvironment(environment), false, host || 'missing HOST');
      assert.equal(runtimeEnvironment.isProductionEnvironment(environment), true, host || 'missing HOST');
      assert.throws(() => runtimeEnvironment.validateJwtSecretEnvironment(environment), /explicit JWT_SECRET/);
      assert.throws(() => runtimeEnvironment.validateAdminBootstrapEnvironment(environment), /Non-development environments/);
    }

    for (const host of ['localhost', '127.0.0.1', '127.0.0.2', '::1', '[::1]']) {
      assert.equal(runtimeEnvironment.isDevelopmentEnvironment({
        NODE_ENV: 'development',
        PROPINET_LOCAL_DEVELOPMENT: 'true',
        HOST: host
      }), true, host);
    }
  });

  test('production classification is fail-closed for unset and deployment-marked environments', () => {
    assert.equal(isProductionEnvironment({ NODE_ENV: 'production' }), true);
    assert.equal(isProductionEnvironment({}), true);
    assert.equal(isProductionEnvironment({ NODE_ENV: 'development', NETLIFY: 'true' }), true);
    assert.equal(isProductionEnvironment({ NODE_ENV: 'development', RENDER: 'production' }), true);
    assert.equal(isDevelopmentEnvironment({ NODE_ENV: 'development' }), true);
    assert.equal(isProductionEnvironment({ NODE_ENV: 'development' }), false);
  });

  test('all deployment markers correctly identify production', () => {
    for (const marker of allDeploymentMarkers) {
      const env = { NODE_ENV: 'development', ...marker };
      const isProd = isProductionEnvironment(env);
      const isDev = isDevelopmentEnvironment(env);
      assert.equal(isProd, true, `Marker ${JSON.stringify(marker)} should be production`);
      assert.equal(isDev, false, `Marker ${JSON.stringify(marker)} should not be development`);
    }
  });

  test('Kubernetes and Azure Container Apps markers independently identify hosted environments', () => {
    const baseline = {
      NODE_ENV: 'development',
      PROPINET_LOCAL_DEVELOPMENT: 'true',
      HOST: '127.0.0.1'
    };
    assert.equal(runtimeEnvironment.isDevelopmentEnvironment(baseline), true);

    for (const marker of [
      { KUBERNETES_SERVICE_HOST: '10.0.0.1' },
      { CONTAINER_APP_NAME: 'propinet-api' }
    ]) {
      const environment = { ...baseline, ...marker };
      assert.equal(runtimeEnvironment.isDevelopmentEnvironment(environment), false, JSON.stringify(marker));
      assert.equal(runtimeEnvironment.isProductionEnvironment(environment), true, JSON.stringify(marker));
      assert.throws(
        () => runtimeEnvironment.validateJwtSecretEnvironment(environment),
        /explicit JWT_SECRET/
      );
    }
  });

  test('NODE_ENV variations are handled correctly', () => {
    assert.equal(isProductionEnvironment({ NODE_ENV: 'PRODUCTION' }), true);
    assert.equal(isProductionEnvironment({ NODE_ENV: 'DEVELOPMENT' }), false);
    assert.equal(isProductionEnvironment({ NODE_ENV: 'Development' }), false);
    assert.equal(isProductionEnvironment({ NODE_ENV: 'dev' }), true);
    assert.equal(isProductionEnvironment({ NODE_ENV: 'prod' }), true);
  });

  test('empty and whitespace NODE_ENV defaults to production', () => {
    assert.equal(isProductionEnvironment({ NODE_ENV: '' }), true);
    assert.equal(isProductionEnvironment({ NODE_ENV: '   ' }), true);
    assert.equal(isProductionEnvironment({ NODE_ENV: '\n' }), true);
  });
});

describe('Environment Consistency for Security Functions', () => {
  test('admin bootstrap and JWT validation use the same production classification', () => {
    const incompleteAdmin = {
      ADMIN_EMAIL: 'admin@propinet.global'
    };
    for (const environment of [
      { NODE_ENV: 'production' },
      { RENDER: 'production' },
      { NODE_ENV: 'development', NETLIFY: 'true' }
    ]) {
      assert.equal(isProductionEnvironment(environment), true);
      assert.throws(() => validateAdminBootstrapEnvironment({
        ...environment,
        ...incompleteAdmin
      }), /Non-development environments require ADMIN_EMAIL/);
      assert.throws(() => validateJwtSecretEnvironment(environment), /explicit JWT_SECRET/);
    }
    assert.equal(validateAdminBootstrapEnvironment({ NODE_ENV: 'development' }), false);
    assert.equal(validateJwtSecretEnvironment({ NODE_ENV: 'development' }), 'dev-secret-change-me');
  });

  test('security functions fail-closed for deployment-marked development environments', () => {
    for (const marker of allDeploymentMarkers) {
      const environment = { NODE_ENV: 'development', ...marker };

      assert.equal(isProductionEnvironment(environment), true);
      assert.throws(() => validateJwtSecretEnvironment(environment), /explicit JWT_SECRET/);
      assert.throws(() => validateAdminBootstrapEnvironment(environment), /Non-development/);
    }
  });
});

describe('JWT Secret Validation', () => {
  test('production rejects repeated JWT secrets while local development remains unchanged', () => {
    for (const secret of ['x'.repeat(32), 'abcd'.repeat(8), '🔒'.repeat(32), '12345678901234567890123456789012']) {
      assert.throws(() => validateJwtSecretEnvironment({
        NODE_ENV: 'production',
        JWT_SECRET: secret
      }), /explicit JWT_SECRET/);
      assert.equal(validateJwtSecretEnvironment({ NODE_ENV: 'development', JWT_SECRET: secret }), secret);
    }
  });

  test('production JWT validation requires a strong explicit non-default secret', () => {
    assert.throws(
      () => validateJwtSecretEnvironment({ NODE_ENV: 'production' }),
      /explicit JWT_SECRET/
    );
    assert.throws(
      () => validateJwtSecretEnvironment({
        NODE_ENV: 'production',
        JWT_SECRET: 'dev-secret-change-me'
      }),
      /explicit JWT_SECRET/
    );
    assert.throws(
      () => validateJwtSecretEnvironment({
        NODE_ENV: 'production',
        JWT_SECRET: 'replace-with-a-valid-secret-that-is-long-enough'
      }),
      /explicit JWT_SECRET/
    );
    assert.throws(
      () => validateJwtSecretEnvironment({
        NODE_ENV: 'production',
        JWT_SECRET: 'synthetic-synthetic-synthetic-synthetic'
      }),
      /explicit JWT_SECRET/
    );
    assert.equal(validateJwtSecretEnvironment({
      NODE_ENV: 'production',
      JWT_SECRET: validJwtSecret
    }), validJwtSecret);
    assert.equal(validateJwtSecretEnvironment({
      NODE_ENV: 'development',
      JWT_SECRET: 'synthetic-development-jwt-secret'
    }), 'synthetic-development-jwt-secret');
  });

  test('production rejects all weak JWT secrets', () => {
    const weakSecrets = [
      '',
      'short',
      '12345678901234567890123456789', // 31 chars
      'dev-secret-change-me',
      'replace-with-secret-key',
      'REPLACE-WITH-A-REAL-SECRET',
      '   ' // whitespace only
    ];

    for (const secret of weakSecrets) {
      assert.throws(
        () => validateJwtSecretEnvironment({
          NODE_ENV: 'production',
          JWT_SECRET: secret
        }),
        /explicit JWT_SECRET/,
        `Should reject: "${secret}"`
      );
    }
  });

  test('production accepts strong JWT secrets', () => {
    const strongSecrets = [
      'b86f54d2a9c31e0746b8f5a31c90e247', // exactly 32 chars
      'a-valid-production-secret-with-at-least-32-characters',
      'super-secure-production-jwt-secret-that-meets-requirements',
      'this-is-a-random-but-valid-production-jwt-secret-key-1234567890'
    ];

    for (const secret of strongSecrets) {
      const result = validateJwtSecretEnvironment({
        NODE_ENV: 'production',
        JWT_SECRET: secret
      });
      assert.equal(result, secret, `Should accept: "${secret}"`);
    }
  });

  test('development accepts any JWT secret or falls back to default', () => {
    const devSecrets = [
      'dev-secret-change-me',
      'short',
      'any-secret-works-in-dev',
      'local-development-secret'
    ];

    for (const secret of devSecrets) {
      const result = validateJwtSecretEnvironment({
        NODE_ENV: 'development',
        JWT_SECRET: secret
      });
      assert.equal(result, secret, `Dev should accept: "${secret}"`);
    }
  });

  test('development falls back to default secret when not specified', () => {
    const result = validateJwtSecretEnvironment({ NODE_ENV: 'development' });
    assert.equal(result, 'dev-secret-change-me');
  });
});

describe('Admin Bootstrap Validation', () => {
  test('production rejects invalid administrator emails and unsafe passwords', () => {
    const valid = {
      NODE_ENV: 'production',
      ADMIN_EMAIL: 'secure-admin@example.com',
      ADMIN_PASSWORD: 'synthetic-admin-password-for-tests'
    };
    for (const email of ['not-an-email', 'admin@', 'admin @example.com']) {
      assert.throws(() => validateAdminBootstrapEnvironment({ ...valid, ADMIN_EMAIL: email }), /ADMIN_EMAIL/);
    }
    for (const password of [' '.repeat(12), 'x'.repeat(12), 'abc'.repeat(4), `${'a'.repeat(1024)}b`, `${'é'.repeat(512)}x`]) {
      assert.throws(() => validateAdminBootstrapEnvironment({ ...valid, ADMIN_PASSWORD: password }), /ADMIN_PASSWORD/);
    }
    assert.equal(validateAdminBootstrapEnvironment({ ...valid, ADMIN_PASSWORD: `${'a'.repeat(71)}b` }), true);
    assert.equal(validateAdminBootstrapEnvironment({ ...valid, ADMIN_PASSWORD: `${'é'.repeat(37)}x` }), true);
    assert.equal(validateAdminBootstrapEnvironment({ ...valid, ADMIN_PASSWORD: `${'é'.repeat(511)}xy` }), true);
    assert.equal(validateAdminBootstrapEnvironment({ NODE_ENV: 'development', ADMIN_PASSWORD: 'x'.repeat(73) }), false);
  });

  test('development allows any admin configuration', () => {
    assert.equal(validateAdminBootstrapEnvironment({ NODE_ENV: 'development' }), false);
    assert.equal(validateAdminBootstrapEnvironment({
      NODE_ENV: 'development',
      ADMIN_EMAIL: 'admin@propinet.global',
      ADMIN_PASSWORD: 'Admin@1234'
    }), false);
  });

  test('production requires valid admin email', () => {
    const password = 'valid-production-admin-password-123';

    assert.throws(() => validateAdminBootstrapEnvironment({
      NODE_ENV: 'production',
      ADMIN_EMAIL: '',
      ADMIN_PASSWORD: password
    }), /ADMIN_EMAIL/);

    assert.throws(() => validateAdminBootstrapEnvironment({
      NODE_ENV: 'production',
      ADMIN_EMAIL: 'admin@your-domain.com',
      ADMIN_PASSWORD: password
    }), /ADMIN_EMAIL/);
  });

  test('production requires strong admin password', () => {
    const email = 'secure-admin@example.com';

    const weakPasswords = [
      '',
      'short',
      'Admin@1234', // default
      'replace-with-password',
      '12345678901' // 11 chars
    ];

    for (const password of weakPasswords) {
      assert.throws(() => validateAdminBootstrapEnvironment({
        NODE_ENV: 'production',
        ADMIN_EMAIL: email,
        ADMIN_PASSWORD: password
      }), /ADMIN_PASSWORD/, `Should reject password: "${password}"`);
    }
  });

  test('production accepts strong admin password', () => {
    const result = validateAdminBootstrapEnvironment({
      NODE_ENV: 'production',
      ADMIN_EMAIL: 'secure-admin@example.com',
      ADMIN_PASSWORD: 'synthetic-admin-password-for-tests'
    });
    assert.equal(result, true);
  });

  test('production identifies deployment-marked environments as requiring production security', () => {
    for (const marker of allDeploymentMarkers) {
      const environment = { NODE_ENV: 'development', ...marker };

      // These should be treated as production, so security validations should be strict
      assert.throws(() => validateAdminBootstrapEnvironment({
        ...environment,
        ADMIN_EMAIL: '',
        ADMIN_PASSWORD: ''
      }), /Non-development/, `Marker ${JSON.stringify(marker)} should be production-like`);
    }
  });
});

describe('CORS Configuration', () => {
  test('CORS policy uses development defaults only for explicit local development', () => {
    const development = parseAllowedOrigins('', {
      port: 3123,
      production: isProductionEnvironment({ NODE_ENV: 'development' })
    });
    assert.deepEqual([...development], ['http://localhost:3123', 'http://127.0.0.1:3123']);

    for (const environment of [
      { NODE_ENV: 'production' },
      { RENDER: 'production' },
      { NODE_ENV: 'development', NETLIFY: 'true' }
    ]) {
      assert.throws(() => parseAllowedOrigins('', {
        production: isProductionEnvironment(environment)
      }), /requires CORS_ORIGIN/);
      const production = parseAllowedOrigins('https://propinet.example', {
        production: isProductionEnvironment(environment)
      });
      assert.deepEqual([...production], ['https://propinet.example']);
    }
  });

  test('development CORS allows localhost on all ports', () => {
    const ports = [3000, 3001, 5000, 8080, 8888];
    for (const port of ports) {
      const origins = parseAllowedOrigins('', {
        port,
        production: false
      });
      assert(origins.has(`http://localhost:${port}`), `Should include localhost:${port}`);
      assert(origins.has(`http://127.0.0.1:${port}`), `Should include 127.0.0.1:${port}`);
    }
  });

  test('production requires explicit CORS origins', () => {
    assert.throws(() => parseAllowedOrigins('', { production: true }), /requires CORS_ORIGIN/);
    assert.throws(() => parseAllowedOrigins('   ', { production: true }), /requires CORS_ORIGIN/);
  });

  test('production rejects non-HTTPS origins', () => {
    assert.throws(() => parseAllowedOrigins('http://example.com', { production: true }), /HTTPS/);
  });

  test('production accepts multiple HTTPS origins', () => {
    const origins = parseAllowedOrigins('https://example.com,https://www.example.com', { production: true });
    assert.equal(origins.size, 2);
    assert(origins.has('https://example.com'));
    assert(origins.has('https://www.example.com'));
  });

  test('CORS rejects origins with invalid components', () => {
    const invalidOrigins = [
      'https://user:pass@example.com', // credentials
      'https://example.com/path', // path
      'https://example.com?query=1', // query
      'https://example.com#hash' // fragment
    ];

    for (const origin of invalidOrigins) {
      assert.throws(() => parseAllowedOrigins(origin, { production: true }), /must be HTTPS origins/);
    }
  });

  test('development can include configured HTTPS origins in addition to localhost', () => {
    const origins = parseAllowedOrigins('https://configured.example.com', {
      port: 3000,
      production: false
    });
    assert.equal(origins.size, 3);
    assert(origins.has('http://localhost:3000'));
    assert(origins.has('http://127.0.0.1:3000'));
    assert(origins.has('https://configured.example.com'));
  });
});
