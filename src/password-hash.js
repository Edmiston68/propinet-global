const crypto = require('node:crypto');
const { promisify } = require('node:util');
const bcrypt = require('bcryptjs');

const scrypt = promisify(crypto.scrypt);
const PREFIX = 'scrypt-v1';
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const SCRYPT_V1_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };

const hashPassword = async password => {
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await scrypt(password, salt, KEY_BYTES, SCRYPT_V1_OPTIONS);
  return `${PREFIX}$${salt.toString('hex')}$${key.toString('hex')}`;
};

const hashPasswordSync = password => {
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = crypto.scryptSync(password, salt, KEY_BYTES, SCRYPT_V1_OPTIONS);
  return `${PREFIX}$${salt.toString('hex')}$${key.toString('hex')}`;
};

const comparePassword = async (password, hash) => {
  if (typeof password !== 'string' || typeof hash !== 'string') return false;
  if (/^\$2[aby]\$/.test(hash)) return bcrypt.compare(password, hash);
  if (Buffer.byteLength(password, 'utf8') > 1024) return false;
  const match = /^scrypt-v1\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(hash);
  if (!match) return false;
  const expected = Buffer.from(match[2], 'hex');
  const actual = await scrypt(password, Buffer.from(match[1], 'hex'), KEY_BYTES, SCRYPT_V1_OPTIONS);
  return crypto.timingSafeEqual(actual, expected);
};

const comparePasswordSync = (password, hash) => {
  if (typeof password !== 'string' || typeof hash !== 'string') return false;
  if (/^\$2[aby]\$/.test(hash)) return bcrypt.compareSync(password, hash);
  if (Buffer.byteLength(password, 'utf8') > 1024) return false;
  const match = /^scrypt-v1\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(hash);
  if (!match) return false;
  const expected = Buffer.from(match[2], 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(match[1], 'hex'), KEY_BYTES, SCRYPT_V1_OPTIONS);
  return crypto.timingSafeEqual(actual, expected);
};

module.exports = { hashPassword, hashPasswordSync, comparePassword, comparePasswordSync };
