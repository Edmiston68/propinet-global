const path = require('node:path');

const describeNativeFailure = (error, nodeVersion = process.version, abi = process.versions.modules) => {
  const message = String(error && error.message || error);
  if (error && error.code === 'ERR_DLOPEN_FAILED' && /NODE_MODULE_VERSION/.test(message)) {
    const built = /compiled against a different Node\.js version using\s+NODE_MODULE_VERSION (\d+)/.exec(message);
    return [
      `better-sqlite3 was built for Node ABI ${built ? built[1] : 'unknown'}, but this is Node ${nodeVersion} (ABI ${abi}).`,
      'Run `npm rebuild better-sqlite3` with this Node version (or `npm ci`) and retry.'
    ].join('\n');
  }
  return `better-sqlite3 failed to load on Node ${nodeVersion}: ${message}\nRun \`npm ci\` to reinstall dependencies.`;
};

const checkNativeModule = (root = path.join(__dirname, '..')) => {
  try {
    const Database = require(require.resolve('better-sqlite3', { paths: [root] }));
    const db = new Database(':memory:');
    const value = db.prepare('SELECT 1 AS value').get().value;
    db.close();
    if (value !== 1) throw new Error('Unexpected SQLite query result');
    return null;
  } catch (error) {
    return describeNativeFailure(error);
  }
};

if (require.main === module) {
  const failure = checkNativeModule();
  if (failure) {
    console.error(failure);
    process.exit(1);
  }
  console.log(`better-sqlite3 native module OK on Node ${process.version} (ABI ${process.versions.modules}).`);
}

module.exports = { checkNativeModule, describeNativeFailure };
