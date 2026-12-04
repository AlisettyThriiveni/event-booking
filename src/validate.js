// Strict input checks: "abc", 2.5, -1, 0, "1e3" or huge numbers are all rejected
const { HttpError } = require('./errors');

function parseIntInRange(value, min, max, field) {
  const ok =
    (typeof value === 'number' && Number.isInteger(value)) ||
    (typeof value === 'string' && /^\d{1,10}$/.test(value));
  const n = ok ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new HttpError(400, `${field} must be a whole number between ${min} and ${max}`);
  }
  return n;
}

function parseId(value, field = 'id') {
  return parseIntInRange(value, 1, 2147483647, field);
}

function requireText(value, field, maxLength) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > maxLength) {
    throw new HttpError(400, `${field} is required (max ${maxLength} characters)`);
  }
  return text;
}

module.exports = { parseIntInRange, parseId, requireText };
