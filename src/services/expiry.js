// G2: holds release themselves when their TTL passes.
// Two layers, so seats come back even if one layer is not running:
//   1. expire-on-read: every request that reads or takes seats calls this first
//   2. a background sweeper that runs every few seconds

// One SQL statement does both steps together:
//   - HELD bookings past expires_at become EXPIRED
//   - exactly their seats become AVAILABLE again
// If two sweeps run at the same moment, the second one waits for the row lock,
// re-checks "status = 'HELD'", and skips rows already expired - so seats are
// never released twice (G5).
async function releaseExpiredHolds(db, eventId = null) {
  const { rows } = await db.query(
    `WITH expired AS (
       UPDATE bookings
          SET status = 'EXPIRED', ended_at = now()
        WHERE status = 'HELD'
          AND expires_at <= now()
          AND ($1::int IS NULL OR event_id = $1::int)
       RETURNING id
     ),
     freed AS (
       UPDATE seats
          SET status = 'AVAILABLE', booking_id = NULL
        WHERE booking_id IN (SELECT id FROM expired)
       RETURNING seat_no
     )
     SELECT (SELECT count(*) FROM expired)::int AS holds,
            (SELECT count(*) FROM freed)::int   AS seats`,
    [eventId]
  );
  return rows[0];
}

function startSweeper(db, intervalMs) {
  const timer = setInterval(async () => {
    try {
      const { holds, seats } = await releaseExpiredHolds(db);
      if (holds > 0) console.log(`Sweeper: expired ${holds} hold(s), released ${seats} seat(s)`);
    } catch (err) {
      console.error('Sweeper failed:', err.message);
    }
  }, intervalMs);
  timer.unref(); // never keeps the process alive on its own
  return timer;
}

module.exports = { releaseExpiredHolds, startSweeper };
