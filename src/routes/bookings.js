// My bookings, plus confirm and cancel. Every route checks ownership on the server (G4).
const express = require('express');
const pool = require('../db');
const { HttpError } = require('../errors');
const { requireAuth } = require('../middleware/auth');
const { parseId } = require('../validate');
const { releaseExpiredHolds } = require('../services/expiry');
const { confirmBooking, cancelBooking, loadBooking, listUserBookings } = require('../services/booking');

const router = express.Router();
router.use(requireAuth);

const KEY_RE = /^[A-Za-z0-9_-]{8,100}$/;

router.get('/mine', async (req, res, next) => {
  try {
    await releaseExpiredHolds(pool);
    res.json({ bookings: await listUserBookings(pool, req.user.id) });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'booking id');
    await releaseExpiredHolds(pool);
    const booking = await loadBooking(pool, id);
    if (!booking) throw new HttpError(404, 'Booking not found');
    if (booking.user_id !== req.user.id) throw new HttpError(403, 'This booking belongs to another user');
    res.json({ booking });
  } catch (err) {
    next(err);
  }
});

// The client sends the key in the Idempotency-Key header (or body.idempotency_key)
router.post('/:id/confirm', async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'booking id');
    const key = String(req.get('Idempotency-Key') || req.body.idempotency_key || '');
    if (!KEY_RE.test(key)) {
      throw new HttpError(400, 'Send an Idempotency-Key of 8-100 letters, digits, "-" or "_"');
    }
    const { booking, replayed } = await confirmBooking({ userId: req.user.id, bookingId: id, idempotencyKey: key });
    res.status(replayed ? 200 : 201).json({ booking, replayed });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/cancel', async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'booking id');
    const { booking, changed } = await cancelBooking({ userId: req.user.id, bookingId: id });
    res.json({ booking, changed });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
