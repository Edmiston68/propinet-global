const addBillingPeriod = (date, period) => {
  const result = new Date(date);
  if (Number.isNaN(result.getTime())) throw new Error('A valid billing start date is required.');

  const dayOfMonth = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + (period === 'annual' ? 12 : 1));
  const lastDayOfMonth = new Date(Date.UTC(
    result.getUTCFullYear(),
    result.getUTCMonth() + 1,
    0
  )).getUTCDate();
  result.setUTCDate(Math.min(dayOfMonth, lastDayOfMonth));
  return result.toISOString();
};

module.exports = { addBillingPeriod };
