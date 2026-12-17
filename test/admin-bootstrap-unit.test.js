const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { test } = require('node:test');
const { initializeAdminUser } = require('../src/admin-bootstrap');
const { hashPassword, comparePassword } = require('../src/password-hash');

const DEFAULT_ADMIN_EMAIL = 'admin@propinet.global';
const DEFAULT_ADMIN_PASSWORD = 'Admin@1234';

const createDatabase = (users = []) => {
  let nextId = users.reduce((maximum, user) => Math.max(maximum, user.id), 0) + 1;
  const statements = [];
  const database = {
    users,
    writes: 0,
    prepare(sql) {
      const statement = sql.replace(/\s+/g, ' ').trim();
      statements.push(statement);
      return {
        get(...parameters) {
          if (statement.startsWith('SELECT id, password_hash, is_admin FROM users WHERE email = ?')) {
            return users.find(user => user.email === parameters[0]);
          }
          if (statement.startsWith('SELECT id, password_hash FROM users WHERE email = ? AND is_admin = 1')) {
            return users.find(user => user.email === parameters[0] && Number(user.is_admin) === 1);
          }
          throw new Error(`Unexpected query: ${statement}`);
        },
        run(...parameters) {
          database.writes += 1;
          if (statement.startsWith('UPDATE users SET is_admin = 1, password_hash = ?')) {
            const user = users.find(({ id }) => id === parameters[2]);
            Object.assign(user, { is_admin: 1, password_hash: parameters[0],
              auth_token_version: (user.auth_token_version || 0) + parameters[1] });
            return { changes: 1 };
          }
          if (statement.startsWith('INSERT INTO users')) {
            const [name, email, password_hash, role] = parameters;
            users.push({ id: nextId++, name, email, password_hash, role, is_admin: 1 });
            return { changes: 1 };
          }
          if (statement.startsWith('UPDATE users SET is_admin = 0, password_hash = ?')) {
            const user = users.find(({ id }) => id === parameters[1]);
            Object.assign(user, { is_admin: 0, password_hash: parameters[0],
              auth_token_version: (user.auth_token_version || 0) + 1 });
            return { changes: 1 };
          }
          throw new Error(`Unexpected update: ${statement}`);
        }
      };
    },
    transaction(callback) {
      return (...args) => callback(...args);
    }
  };
  return database;
};

const initialize = (database, { email, password = 'secure-admin-password', production = true } = {}) => (
  initializeAdminUser(database, { email, password, production })
);

test('ordinary account matching ADMIN_EMAIL is never promoted', () => {
  for (const production of [true, false]) {
    const ordinaryAccount = {
      id: 1,
      email: 'admin@propinet.test',
      password_hash: bcrypt.hashSync('user-password', 4),
      is_admin: 0
    };
    const database = createDatabase([ordinaryAccount]);

    assert.throws(
      () => initialize(database, { email: ordinaryAccount.email, production }),
      /Refusing to grant administrator privileges/
    );
    assert.equal(ordinaryAccount.is_admin, 0);
    assert.equal(database.writes, 0);
  }
});

test('existing legitimate administrator remains administrator with the same credentials', () => {
  const passwordHash = bcrypt.hashSync('existing-admin-password', 4);
  const existingAdmin = {
    id: 1,
    email: 'admin@propinet.test',
    password_hash: passwordHash,
    is_admin: 1
  };
  const database = createDatabase([existingAdmin]);

  initialize(database, { email: existingAdmin.email });

  assert.equal(existingAdmin.is_admin, 1);
  assert.equal(existingAdmin.password_hash, passwordHash);
  assert.equal(existingAdmin.auth_token_version, 0);
  assert.equal(database.users.length, 1);
});

test('bootstrap preserves a default administrator password changed to a versioned hash', async () => {
  const passwordHash = await hashPassword('a long changed administrator password');
  const existingAdmin = {
    id: 1,
    email: DEFAULT_ADMIN_EMAIL,
    password_hash: passwordHash,
    is_admin: 1
  };
  const database = createDatabase([existingAdmin]);
  initialize(database, { email: DEFAULT_ADMIN_EMAIL });
  assert.equal(existingAdmin.is_admin, 1);
  assert.equal(existingAdmin.password_hash, passwordHash);
});

test('production replaces the default administrator without retaining default credentials', async () => {
  const defaultAdmin = {
    id: 1,
    email: DEFAULT_ADMIN_EMAIL,
    password_hash: bcrypt.hashSync(DEFAULT_ADMIN_PASSWORD, 4),
    is_admin: 1
  };
  const database = createDatabase([defaultAdmin]);

  initialize(database, {
    email: 'secure-admin@propinet.test',
    password: 'secure-production-password'
  });

  const replacementAdmin = database.users.find(user => user.email === 'secure-admin@propinet.test');
  assert.equal(replacementAdmin.is_admin, 1);
  assert.equal(await comparePassword('secure-production-password', replacementAdmin.password_hash), true);
  assert.equal(defaultAdmin.is_admin, 0);
  assert.equal(defaultAdmin.auth_token_version, 1);
  assert.equal(bcrypt.compareSync(DEFAULT_ADMIN_PASSWORD, defaultAdmin.password_hash), false);
});

test('new administrator hashes distinguish long multibyte passwords', async () => {
  const password = 'é'.repeat(37);
  const database = createDatabase();
  initialize(database, { email: 'new-admin@propinet.test', password });
  const hash = database.users[0].password_hash;
  assert.match(hash, /^scrypt-v1\$/);
  assert.equal(await comparePassword(password, hash), true);
  assert.equal(await comparePassword(`${password}suffix`, hash), false);
});

test('production disables scrypt-hashed development default credentials', async () => {
  for (const retainDefaultEmail of [true, false]) {
    const database = createDatabase();
    initialize(database, { email: DEFAULT_ADMIN_EMAIL, password: DEFAULT_ADMIN_PASSWORD, production: false });
    const defaultAdmin = database.users[0];
    initialize(database, {
      email: retainDefaultEmail ? DEFAULT_ADMIN_EMAIL : 'secure-admin@propinet.test',
      password: 'secure-production-password'
    });
    assert.equal(await comparePassword(DEFAULT_ADMIN_PASSWORD, defaultAdmin.password_hash), false);
    assert.equal(defaultAdmin.is_admin, retainDefaultEmail ? 1 : 0);
    assert.equal(defaultAdmin.auth_token_version, 1);
    if (retainDefaultEmail) {
      assert.equal(await comparePassword('secure-production-password', defaultAdmin.password_hash), true);
    }
  }
});

test('production rotates the reused default administrator password without demoting the admin', async () => {
  const defaultAdmin = {
    id: 1,
    email: DEFAULT_ADMIN_EMAIL,
    password_hash: bcrypt.hashSync(DEFAULT_ADMIN_PASSWORD, 4),
    is_admin: 1
  };
  const database = createDatabase([defaultAdmin]);

  const password = '密'.repeat(30);
  initialize(database, {
    email: DEFAULT_ADMIN_EMAIL,
    password
  });

  assert.equal(defaultAdmin.is_admin, 1);
  assert.equal(defaultAdmin.auth_token_version, 1);
  assert.equal(await comparePassword(DEFAULT_ADMIN_PASSWORD, defaultAdmin.password_hash), false);
  assert.equal(await comparePassword(password, defaultAdmin.password_hash), true);
  assert.equal(await comparePassword(`${password}suffix`, defaultAdmin.password_hash), false);
  assert.equal(database.users.length, 1);
});

test('replacing the default admin preserves other legitimate administrators', () => {
  const defaultAdmin = {
    id: 1,
    email: DEFAULT_ADMIN_EMAIL,
    password_hash: bcrypt.hashSync(DEFAULT_ADMIN_PASSWORD, 4),
    is_admin: 1
  };
  const otherAdminPasswordHash = bcrypt.hashSync('other-admin-password', 4);
  const otherAdmin = {
    id: 2,
    email: 'other-admin@propinet.test',
    password_hash: otherAdminPasswordHash,
    is_admin: 1
  };
  const database = createDatabase([defaultAdmin, otherAdmin]);

  initialize(database, { email: 'secure-admin@propinet.test' });

  assert.equal(defaultAdmin.is_admin, 0);
  assert.equal(otherAdmin.is_admin, 1);
  assert.equal(otherAdmin.password_hash, otherAdminPasswordHash);
});
