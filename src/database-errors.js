class DatabaseError extends Error {
  constructor(message, { code, outcomeUnknown = false } = {}) {
    super(message);
    this.name = 'DatabaseError';
    this.code = typeof code === 'string' && /^[A-Z0-9][A-Z0-9_]{0,31}$/.test(code)
      ? code
      : undefined;
    this.outcomeUnknown = outcomeUnknown;
  }
}

module.exports = { DatabaseError };
