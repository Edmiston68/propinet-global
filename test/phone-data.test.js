const assert = require('node:assert/strict');
const { test } = require('node:test');
const { normalizeWhatsAppNumber, whatsappUrl } = require('../phone-data');

test('WhatsApp contact numbers are normalized and validated for global listings', () => {
  assert.equal(normalizeWhatsAppNumber('0801 234-5678', 'NG'), '2348012345678');
  assert.equal(normalizeWhatsAppNumber('+44 (20) 1234-5678', 'GB'), '442012345678');
  assert.equal(normalizeWhatsAppNumber('0044 20 1234 5678', 'GB'), '442012345678');
  assert.equal(normalizeWhatsAppNumber('234 801 234 5678', 'NG'), '2348012345678');
  assert.equal(normalizeWhatsAppNumber('020 1234 5678', 'GB'), '');
  assert.equal(normalizeWhatsAppNumber('2025550100', 'US'), '');
  assert.equal(normalizeWhatsAppNumber('0801 234-5678', 'US'), '');
  assert.equal(normalizeWhatsAppNumber('not a phone number', 'NG'), '');
  assert.equal(normalizeWhatsAppNumber('+1234', 'US'), '');
  assert.equal(normalizeWhatsAppNumber('+1234567890123456', 'US'), '');
});

test('WhatsApp links use validated phone numbers and never target sample listings', () => {
  const listing = {
    contact: '0801 234-5678',
    countryCode: 'NG',
    title: 'Test property',
    location: 'Lagos',
    sample: false
  };
  assert.equal(
    whatsappUrl(listing),
    `https://wa.me/2348012345678?text=${encodeURIComponent('Hello, I saw your listing on PROPINET GLOBAL: Test property in Lagos. Is it available?')}`
  );
  assert.equal(whatsappUrl({ ...listing, sample: true }), '');
  assert.equal(whatsappUrl({ ...listing, contact: 'not a number' }), '');
});
