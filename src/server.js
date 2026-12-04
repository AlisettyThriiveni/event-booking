// Starts the HTTP server and the background hold sweeper
const config = require('./config');
const pool = require('./db');
const { createApp } = require('./app');
const { startSweeper } = require('./services/expiry');

if (!config.jwtSecret || !config.databaseUrl) {
  console.error('Missing JWT_SECRET or DATABASE_URL in environment');
  process.exit(1);
}

createApp().listen(config.port, () => {
  console.log(`Event booking server running on http://localhost:${config.port}`);
  console.log(`Holds last ${config.holdTtlSeconds}s, sweeper runs every ${config.sweepIntervalMs / 1000}s`);
});
startSweeper(pool, config.sweepIntervalMs);
