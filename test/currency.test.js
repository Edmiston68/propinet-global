const assert = require('node:assert/strict');
const { test } = require('node:test');
const currencyData = require('../currency-data');

test('property country determines the listing currency', () => {
  assert.equal(currencyData.countryCurrency('NG'), 'NGN');
  assert.equal(currencyData.countryCurrency('US'), 'USD');
  assert.equal(currencyData.countryCurrency('GB'), 'GBP');
  assert.equal(currencyData.countryCurrency('DE'), 'EUR');
  assert.equal(currencyData.countryCurrency('AO'), 'AOA');
  assert.equal(currencyData.countryCurrency('FJ'), 'FJD');
  assert.ok(Object.keys(currencyData.countries).length >= 180);
  assert.equal(currencyData.countryCurrency('unknown'), '');
});

test('currency conversion is an estimate and leaves the original amount unchanged', () => {
  const originalPrice = 285000000;
  const estimates = {
    NGN: { rates: { USD: 0.00065, GBP: 0.0005, EUR: 0.0006 } }
  };

  assert.deepEqual(currencyData.convertEstimate(originalPrice, 'NGN', 'NGN', estimates), {
    amount: originalPrice,
    estimated: false,
    rate: 1
  });
  assert.deepEqual(currencyData.convertEstimate(originalPrice, 'NGN', 'USD', estimates), {
    amount: 185250,
    estimated: true,
    rate: 0.00065
  });
  assert.equal(originalPrice, 285000000);
  assert.equal(currencyData.convertEstimate(originalPrice, 'NGN', 'CAD', estimates), null);
});

test('max-price filtering excludes prices that cannot be converted safely', () => {
  const rates = { NGN: { rates: { USD: 0.00065 } } };

  assert.equal(currencyData.isWithinMaxPrice(100000000, 'NGN', 'USD', rates, 100000), true);
  assert.equal(currencyData.isWithinMaxPrice(200000000, 'NGN', 'USD', rates, 100000), false);
  assert.equal(currencyData.isWithinMaxPrice(100000, 'GBP', 'USD', rates, 200000), false);
  assert.equal(currencyData.isWithinMaxPrice(0, 'NGN', 'USD', rates, 100000), false);
  assert.equal(currencyData.isWithinMaxPrice(100000, 'GBP', 'USD', rates, Infinity), true);
});

test('NGN investment-alert limits convert mixed-currency listing prices before comparison', () => {
  const rates = {
    USD: { rates: { NGN: 1500 } },
    GBP: { rates: { NGN: 1900 } },
    EUR: { rates: { NGN: 1650 } },
    NGN: { rates: { NGN: 1 } }
  };
  const usdListingPrice = 1000;

  assert.equal(currencyData.isWithinAmountRange(usdListingPrice, 'USD', 'NGN', rates, 1400000, 1600000), true);
  assert.equal(currencyData.isWithinAmountRange(1000, 'GBP', 'NGN', rates, 1800000, 2000000), true);
  assert.equal(currencyData.isWithinAmountRange(1000, 'EUR', 'NGN', rates, 1600000, 1700000), true);
  assert.equal(currencyData.isWithinAmountRange(1500000, 'NGN', 'NGN', rates, 1400000, 1600000), true);
  assert.equal(currencyData.isWithinAmountRange(usdListingPrice, 'USD', 'NGN', rates, 1600001, null), false);
  assert.equal(currencyData.isWithinAmountRange(1000, 'USD', 'NGN', rates, null, 1499999), false);
  assert.equal(currencyData.isWithinAmountRange(1000, 'CAD', 'NGN', rates, 1, 2000000), false);
  assert.equal(currencyData.isWithinAmountRange(1000, 'CAD', 'NGN', rates, null, null), true);
  assert.equal(usdListingPrice, 1000, 'currency matching must not mutate the source listing price');
});