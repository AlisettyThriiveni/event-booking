// The seat rules: hold, confirm, cancel. Every function runs in one transaction.
const config = require('../config');
const { HttpError } = require('../errors');
const { withTransaction } = require('./tx');
const { releaseExpiredHolds } = require('./expiry');

const BOOKING_SELECT = `
  SELECT b.id, b.event_id, b.user_id, b.seat_count, b.seat_numbers, b.status,
         b.expires_at, b.confirmed_at, b.ended_at, b.created_at,
         CASE WHEN b.status = 'HELD'
              THEN GREATEST(0, CEIL(EXTRACT(EPOCH FROM (b.expires_at - now()))))::int
         END AS seconds_left,
         e.name AS event_name, e.venue, e.starts_at
    FROM bookings b
    JOIN events e ON e.id = b.event_id`;

async function loadBooking(db, id) {
  const { rows } = await db.query(`${BOOKING_SELECT} WHERE b.id = $1`, [id]);
  return rows[0];
}

async function listUserBookings(db, userId) {
  const { rows } = await db.query(`${BOOKING_SELECT} WHERE b.user_id = $1 ORDER BY b.created_at DESC`, [userId]);
  return rows;
}

// Gives the booking's seats back to inventory and closes it with a final status
async function endBooking(db, bookingId, finalStatus) {
  await db.query('UPDATE bookings SET status = $2, ended_at = now() WHERE id = $1', [bookingId, finalStatus]);
  await db.query(`UPDATE seats SET status = 'AVAILABLE', booking_id = NULL WHERE booking_id = $1`, [bookingId]);
}

// Locks the booking row so confirm/cancel on the same booking run one at a
// time, and checks ownership on the server (G4).
async function lockOwnBooking(db, bookingId, userId) {
  const { rows } = await db.query(
    `SELECT id, user_id, event_id, status, idempotency_key,
            (expires_at <= now()) AS is_expired
       FROM bookings WHERE id = $1 FOR UPDATE`,
    [bookingId]
  );
  const booking = rows[0];
  if (!booking) throw new HttpError(404, 'Booking not found');
  if (booking.user_id !== userId) throw new HttpError(403, 'This booking belongs to another user');
  return booking;
}

// HOLD - G1, no oversell.
// The UPDATE only takes seat rows that are still AVAILABLE, and locks them.
// FOR UPDATE SKIP LOCKED: seats another request is taking at this very moment
// are skipped (not waited on and never shared).
// Then the rows-affected check: if we got fewer seats than asked for, we throw,
// the transaction rolls back, and nobody gets a partial or double seat.
async function holdSeats({ userId, eventId, count }) {
  return withTransaction(async (db) => {
    await releaseExpiredHolds(db, eventId);

    const { rows: eventRows } = await db.query(
      'SELECT id, (starts_at <= now()) AS started FROM events WHERE id = $1',
      [eventId]
    );
    const event = eventRows[0];
    if (!event) throw new HttpError(404, 'Event not found');
    if (event.started) throw new HttpError(409, 'This event has already started');

    const { rows: created } = await db.query(
      `INSERT INTO bookings (event_id, user_id, seat_count, status, expires_at)
       VALUES ($1, $2, $3, 'HELD', now() + make_interval(secs => $4))
       RETURNING id`,
      [eventId, userId, count, config.holdTtlSeconds]
    );
    const bookingId = created[0].id;

    // MATERIALIZED: pick the seats exactly once. (Written as "seat_no IN
    // (subquery)" Postgres may re-run the subquery for every row and keep
    // taking seats past the LIMIT - our tests caught that.)
    const taken = await db.query(
      `WITH picked AS MATERIALIZED (
         SELECT seat_no FROM seats
          WHERE event_id = $2 AND status = 'AVAILABLE'
          ORDER BY seat_no
          LIMIT $3
          FOR UPDATE SKIP LOCKED
       )
       UPDATE seats s SET status = 'HELD', booking_id = $1
         FROM picked p
        WHERE s.event_id = $2 AND s.seat_no = p.seat_no AND s.status = 'AVAILABLE'
       RETURNING s.seat_no`,
      [bookingId, eventId, count]
    );

    if (taken.rowCount !== count) {
      throw new HttpError(409, taken.rowCount === 0 ? 'Sold out - no seats left' : `Only ${taken.rowCount} seat(s) are free right now`);
    }

    const seats = taken.rows.map((r) => r.seat_no).sort((a, b) => a - b);
    await db.query('UPDATE bookings SET seat_numbers = $2 WHERE id = $1', [bookingId, seats]);
    return loadBooking(db, bookingId);
  });
}

// CONFIRM - G3, idempotent.
// The first confirm stores the key on the booking. A retry with the same key
// returns that same stored booking; it never creates a second one. Two
// confirms at the same instant are put in a queue by the row lock (FOR UPDATE).
async function confirmBooking({ userId, bookingId, idempotencyKey }) {
  return withTransaction(async (db) => {
    const booking = await lockOwnBooking(db, bookingId, userId);

    if (booking.status === 'CONFIRMED') {
      if (booking.idempotency_key === idempotencyKey) {
        return { booking: await loadBooking(db, bookingId), replayed: true };
      }
      throw new HttpError(409, 'This booking was already confirmed with a different idempotency key');
    }

    if (booking.status === 'HELD' && booking.is_expired) {
      await endBooking(db, bookingId, 'EXPIRED');
      return {
        failAfterCommit: new HttpError(410, 'Your hold expired and the seats were released. Please hold again.'),
      };
    }

    if (booking.status === 'EXPIRED') {
      throw new HttpError(410, 'Your hold expired and the seats were released. Please hold again.');
    }
    if (booking.status !== 'HELD') {
      throw new HttpError(409, `This hold is ${booking.status.toLowerCase()} and can no longer be confirmed`);
    }

    const reused = await db.query('SELECT id FROM bookings WHERE user_id = $1 AND idempotency_key = $2', [
      userId,
      idempotencyKey,
    ]);
    if (reused.rowCount > 0) {
      throw new HttpError(409, `This idempotency key was already used for booking #${reused.rows[0].id}`);
    }

    await db.query(
      `UPDATE bookings SET status = 'CONFIRMED', idempotency_key = $2, confirmed_at = now() WHERE id = $1`,
      [bookingId, idempotencyKey]
    );
    await db.query(`UPDATE seats SET status = 'BOOKED' WHERE booking_id = $1`, [bookingId]);
    return { booking: await loadBooking(db, bookingId), replayed: false };
  });
}

// CANCEL - a hold or a confirmed booking. Cancelling twice is safe:
// the second call finds it already closed and changes nothing.
async function cancelBooking({ userId, bookingId }) {
  return withTransaction(async (db) => {
    const booking = await lockOwnBooking(db, bookingId, userId);

    if (booking.status === 'CANCELLED' || booking.status === 'EXPIRED') {
      return { booking: await loadBooking(db, bookingId), changed: false };
    }
    if (booking.status === 'HELD' && booking.is_expired) {
      await endBooking(db, bookingId, 'EXPIRED');
      return { booking: await loadBooking(db, bookingId), changed: false };
    }

    await endBooking(db, bookingId, 'CANCELLED');
    return { booking: await loadBooking(db, bookingId), changed: true };
  });
}

module.exports = { holdSeats, confirmBooking, cancelBooking, loadBooking, listUserBookings };
