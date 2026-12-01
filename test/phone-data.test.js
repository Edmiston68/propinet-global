const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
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

test('browser app binds the contact helper loaded by the page', () => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  assert.ok(indexHtml.indexOf('src="phone-data.js"') < indexHtml.indexOf('src="app.js"'));
  assert.match(appSource, /const PHONE_DATA = window\.PROPINET_CONTACT_DATA;/);
});

test('browser search includes backend-supported builders, engineers, mechanics, and technicians', () => {
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  assert.match(appSource, /develop: \{ types: \["development", "builders", "engineer"\]/);
  assert.match(appSource, /marketplace: \{ types: \["vehicle", "machinery", "mechanic", "technician"\]/);
  assert.match(appSource, /engineer: "Engineer \/ architect"/);
  assert.match(appSource, /technician: "Mechanic \/ technician"/);
});
