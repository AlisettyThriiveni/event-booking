// Events: organisers create them; every signed-in user can browse them, see
// live availability and the seat map, and hold seats. Holds are created under an event: POST /api/events/:id/holds
const express = require('express');
const pool = require('../db');
const config = require('../config');
const { HttpError } = require('../errors');
const { requireAuth, requireOrganiser } = require('../middleware/auth');
const { parseIntInRange, parseId, requireText } = require('../validate');
const { withTransaction } = require('../services/tx');
const { releaseExpiredHolds } = require('../services/expiry');
const { holdSeats } = require('../services/booking');

const router = express.Router();
router.use(requireAuth); // the spec: "anyone signed in can list events"

// Counts come from the seat rows themselves, so they always add up (G5)
const EVENT_SELECT = `
  SELECT e.id, e.name, e.venue, e.starts_at, e.capacity, e.organiser_id,
         u.name AS organiser_name,
         count(*) FILTER (WHERE s.status = 'AVAILABLE')::int AS available,
         count(*) FILTER (WHERE s.status = 'HELD')::int      AS held,
         count(*) FILTER (WHERE s.status = 'BOOKED')::int    AS booked
    FROM events e
    JOIN users u ON u.id = e.organiser_id
    JOIN seats s ON s.event_id = e.id`;

// Create an event (organisers only). Seat rows 1..capacity are created in the
// same transaction, so an event can never exist with the wrong number of seats.
router.post('/', requireOrganiser, async (req, res, next) => {
  try {
    const name = requireText(req.body.name, 'Event name', 200);
    const venue = typeof req.body.venue === 'string' ? req.body.venue.trim().slice(0, 200) : '';
    const startsAt = new Date(req.body.starts_at);
    if (typeof req.body.starts_at !== 'string' || Number.isNaN(startsAt.getTime())) {
      throw new HttpError(400, 'starts_at must be a valid date and time');
    }
    if (startsAt <= new Date()) throw new HttpError(400, 'Event start time must be in the future');
    const capacity = parseIntInRange(req.body.capacity, 1, config.maxCapacity, 'capacity');

    const event = await withTransaction(async (db) => {
      const { rows } = await db.query(
        `INSERT INTO events (organiser_id, name, venue, starts_at, capacity)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [req.user.id, name, venue, startsAt.toISOString(), capacity]
      );
      const eventId = rows[0].id;
      await db.query('INSERT INTO seats (event_id, seat_no) SELECT $1, n FROM generate_series(1, $2::int) AS n', [
        eventId,
        capacity,
      ]);
      const created = await db.query(`${EVENT_SELECT} WHERE e.id = $1 GROUP BY e.id, u.name`, [eventId]);
      return created.rows[0];
    });
    res.status(201).json({ event });
  } catch (err) {
    next(err);
  }
});

// Browse upcoming events with live availability
router.get('/', async (req, res, next) => {
  try {
    await releaseExpiredHolds(pool); // expire-on-read keeps the numbers honest
    const { rows } = await pool.query(
      `${EVENT_SELECT}
        WHERE e.starts_at > now()
        GROUP BY e.id, u.name
        ORDER BY e.starts_at
        LIMIT 200`
    );
    res.json({ events: rows });
  } catch (err) {
    next(err);
  }
});

// One event, plus a reconciliation check (G5): the seat rows and the bookings
// table are counted separately and must agree exactly.
router.get('/:id', async (req, res, next) => {
  try {
    const eventId = parseId(req.params.id, 'event id');
    await releaseExpiredHolds(pool, eventId);

    const { rows } = await pool.query(`${EVENT_SELECT} WHERE e.id = $1 GROUP BY e.id, u.name`, [eventId]);
    const event = rows[0];
    if (!event) throw new HttpError(404, 'Event not found');

    const books = await pool.query(
      `SELECT COALESCE(SUM(seat_count) FILTER (WHERE status = 'HELD'), 0)::int      AS active_holds,
              COALESCE(SUM(seat_count) FILTER (WHERE status = 'CONFIRMED'), 0)::int AS confirmed_bookings
         FROM bookings WHERE event_id = $1`,
      [eventId]
    );
    const { active_holds: activeHolds, confirmed_bookings: confirmed } = books.rows[0];
    const reconciled =
      event.available === event.capacity - activeHolds - confirmed &&
      event.held === activeHolds &&
      event.booked === confirmed;

    res.json({
      event,
      books: {
        capacity: event.capacity,
        active_holds: activeHolds,
        confirmed_bookings: confirmed,
        available: event.available,
        reconciled,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Live seat map: every seat's status. "mine" marks the caller's own seats.
// Other people's booking ids are never exposed.
router.get('/:id/seats', async (req, res, next) => {
  try {
    const eventId = parseId(req.params.id, 'event id');
    await releaseExpiredHolds(pool, eventId);
    const { rows } = await pool.query(
      `SELECT s.seat_no AS n, s.status AS s, COALESCE(b.user_id = $2, false) AS mine
         FROM seats s
         LEFT JOIN bookings b ON b.id = s.booking_id
        WHERE s.event_id = $1
        ORDER BY s.seat_no`,
      [eventId, req.user.id]
    );
    if (!rows.length) throw new HttpError(404, 'Event not found');
    res.json({ seats: rows });
  } catch (err) {
    next(err);
  }
});

// Hold seats: body { "count": 2 }
router.post('/:id/holds', async (req, res, next) => {
  try {
    const eventId = parseId(req.params.id, 'event id');
    const count = parseIntInRange(req.body.count, 1, config.maxSeatsPerHold, 'count');
    const booking = await holdSeats({ userId: req.user.id, eventId, count });
    res.status(201).json({ booking });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
