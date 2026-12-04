// Runs a function inside one database transaction (all-or-nothing).
// If Postgres reports a deadlock (40P01) or serialization failure (40001),
// the whole transaction is safely retried a couple of times.
const pool = require('../db');

const RETRYABLE = new Set(['40001', '40P01']);

async function withTransaction(work, { retries = 3 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const client = await pool.connect();
    let result;
    let broken = false;
    try {
      await client.query('BEGIN');
      result = await work(client);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {
        broken = true; // the connection itself failed - do not reuse it
      });
      if (RETRYABLE.has(err.code) && attempt < retries) continue;
      throw err;
    } finally {
      client.release(broken);
    }
    // Some outcomes must be saved first and reported as an error afterwards
    // (for example: a hold found expired is released, then 410 is returned).
    if (result && result.failAfterCommit) throw result.failAfterCommit;
    return result;
  }
}

module.exports = { withTransaction };
