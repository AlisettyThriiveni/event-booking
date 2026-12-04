// Database connection pool - every file shares this one pool
const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.dbPoolMax,
  // Neon closes idle connections (and suspends the database when nobody uses
  // it). Dropping our own idle connections after 10 s means we never hand a
  // dead connection to a request; waking a sleeping database can take a few
  // seconds, so allow 15 s to connect.
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 15000,
  keepAlive: true,
});

// An idle connection dropped by the server must not crash the app
pool.on('error', (err) => console.error('Idle database connection error:', err.message));

module.exports = pool;
