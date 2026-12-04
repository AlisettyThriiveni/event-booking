// All settings in one place. Values come from .env locally and from the
// host's environment variables on Render.
require('dotenv').config({ quiet: true });

function intFromEnv(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

module.exports = {
  port: intFromEnv('PORT', 3000),
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  holdTtlSeconds: intFromEnv('HOLD_TTL_SECONDS', 120), // how long a hold keeps seats
  sweepIntervalMs: intFromEnv('SWEEP_INTERVAL_MS', 15000), // background expiry sweep
  dbPoolMax: intFromEnv('DB_POOL_MAX', 10),
  maxSeatsPerHold: 10,
  maxCapacity: 5000,
};
