// Database connection pool - every file shares this one pool
const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.dbPoolMax,
});

// An idle connection dropped by the server must not crash the app
pool.on('error', (err) => console.error('Idle database connection error:', err.message));

module.exports = pool;
