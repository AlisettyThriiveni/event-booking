// End-to-end tests against a real Postgres database (DATABASE_URL from .env).
// Run "npm run migrate" once, then "npm test".
// Every run uses fresh random emails, so it never clashes with existing data.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const pool = require('../src/db');
const { createApp } = require('../src/app');

let server;
let base;
const run = randomUUID().slice(0, 8);

async function api(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function signup(name, role = 'user') {
  const { status, data } = await api('POST', '/api/auth/signup', {
    body: { name, email: `${name}-${run}@test.local`, password: 'password123', role },
  });
  assert.equal(status, 201, JSON.stringify(data));
  return data.token;
}

const tomorrow = () => new Date(Date.now() + 24 * 3600 * 1000).toISOString();

async function createEvent(token, capacity) {
  const { status, data } = await api('POST', '/api/events', {
    token,
    body: { name: `Test Event ${run}`, venue: 'Test Hall', starts_at: tomorrow(), capacity },
  });
  assert.equal(status, 201, JSON.stringify(data));
  return data.event;
}

const hold = (token, eventId, count) => api('POST', `/api/events/${eventId}/holds`, { token, body: { count } });
const confirm = (token, bookingId, key) =>
  api('POST', `/api/bookings/${bookingId}/confirm`, { token, headers: key ? { 'Idempotency-Key': key } : {} });
const newKey = () => `key-${randomUUID()}`;

let organiser;
let alice;
let bob;

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  [organiser, alice, bob] = await Promise.all([signup('organiser', 'organiser'), signup('alice'), signup('bob')]);
});

// Remove everything this run created, so tests never leave junk in the database
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  const mine = `SELECT id FROM events WHERE organiser_id IN (SELECT id FROM users WHERE email LIKE '%-' || $1 || '@test.local')`;
  await pool.query(`DELETE FROM seats WHERE event_id IN (${mine})`, [run]);
  await pool.query(`DELETE FROM bookings WHERE event_id IN (${mine}) OR user_id IN (SELECT id FROM users WHERE email LIKE '%-' || $1 || '@test.local')`, [run]);
  await pool.query(`DELETE FROM events WHERE id IN (${mine})`, [run]);
  await pool.query(`DELETE FROM users WHERE email LIKE '%-' || $1 || '@test.local'`, [run]);
  await pool.end();
});

test('accounts: duplicate email, wrong password and missing token are refused', async () => {
  const email = `alice-${run}@test.local`;
  assert.equal((await api('POST', '/api/auth/signup', { body: { name: 'x', email, password: 'password123' } })).status, 409);
  assert.equal((await api('POST', '/api/auth/login', { body: { email, password: 'wrong-pass' } })).status, 401);
  assert.equal((await api('POST', '/api/auth/login', { body: { email, password: 'password123' } })).status, 200);
  assert.equal((await api('GET', '/api/events')).status, 401);
  assert.equal((await api('GET', '/api/bookings/mine')).status, 401);
});

test('seat map: live status of every seat, "mine" marks only my seats', async () => {
  const event = await createEvent(organiser, 6);
  await hold(alice, event.id, 2);
  assert.equal((await api('GET', `/api/events/${event.id}/seats`)).status, 401, 'needs a login');

  const mine = await api('GET', `/api/events/${event.id}/seats`, { token: alice });
  assert.equal(mine.data.seats.length, 6);
  assert.equal(mine.data.seats.filter((x) => x.s === 'HELD').length, 2);
  assert.deepEqual(mine.data.seats.filter((x) => x.mine).map((x) => x.n), [1, 2]);
  const bobs = await api('GET', `/api/events/${event.id}/seats`, { token: bob });
  assert.ok(bobs.data.seats.every((x) => x.mine === false), "Bob does not own Alice's seats");
  assert.equal((await api('GET', '/api/events/999999999/seats', { token: bob })).status, 404);
});

test('only organisers can create events, and bad input is rejected', async () => {
  const valid = { name: 'Concert', starts_at: tomorrow(), capacity: 10 };
  assert.equal((await api('POST', '/api/events', { token: alice, body: valid })).status, 403);

  const badInputs = [
    { capacity: 0 },
    { capacity: -5 },
    { capacity: 2.5 },
    { capacity: '10abc' },
    { capacity: 5001 },
    { capacity: 99999999999 },
    { name: '' },
    { starts_at: '2020-01-01T10:00:00Z' },
    { starts_at: 'not a date' },
  ];
  for (const bad of badInputs) {
    const res = await api('POST', '/api/events', { token: organiser, body: { ...valid, ...bad } });
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(bad)}`);
  }
});

test('hold, confirm, my bookings, cancel - the full flow', async () => {
  const event = await createEvent(organiser, 10);

  const h = await hold(alice, event.id, 3);
  assert.equal(h.status, 201);
  assert.equal(h.data.booking.status, 'HELD');
  assert.deepEqual(h.data.booking.seat_numbers, [1, 2, 3]);
  assert.ok(h.data.booking.seconds_left > 0 && h.data.booking.seconds_left <= 120);

  const id = h.data.booking.id;
  const c = await confirm(alice, id, newKey());
  assert.equal(c.status, 201);
  assert.equal(c.data.booking.status, 'CONFIRMED');

  const mine = await api('GET', '/api/bookings/mine', { token: alice });
  assert.ok(mine.data.bookings.some((b) => b.id === id && b.status === 'CONFIRMED'));
  const bobs = await api('GET', '/api/bookings/mine', { token: bob });
  assert.ok(!bobs.data.bookings.some((b) => b.id === id), "Bob does not see Alice's booking");

  let detail = await api('GET', `/api/events/${event.id}`, { token: bob });
  assert.equal(detail.data.event.available, 7);
  assert.equal(detail.data.event.booked, 3);
  assert.equal(detail.data.books.reconciled, true);

  const cancel = await api('POST', `/api/bookings/${id}/cancel`, { token: alice });
  assert.equal(cancel.data.booking.status, 'CANCELLED');
  const again = await api('POST', `/api/bookings/${id}/cancel`, { token: alice });
  assert.equal(again.status, 200);
  assert.equal(again.data.changed, false, 'cancelling twice changes nothing');

  detail = await api('GET', `/api/events/${event.id}`, { token: bob });
  assert.equal(detail.data.event.available, 10);
  assert.equal(detail.data.books.reconciled, true);

  // A cancelled booking cannot be confirmed again
  assert.equal((await confirm(alice, id, newKey())).status, 409);
});

test('hold input edge cases', async () => {
  const event = await createEvent(organiser, 5);
  for (const count of [0, -1, 1.5, 11, 'two', null]) {
    const res = await hold(alice, event.id, count);
    assert.equal(res.status, 400, `expected 400 for count=${JSON.stringify(count)}`);
  }
  assert.equal((await hold(alice, 999999999, 1)).status, 404);
  assert.equal((await hold(alice, 'abc', 1)).status, 400);

  // Asking for more seats than are left is refused and takes nothing
  assert.equal((await hold(alice, event.id, 4)).status, 201);
  assert.equal((await hold(bob, event.id, 2)).status, 409);
  const detail = await api('GET', `/api/events/${event.id}`, { token: bob });
  assert.equal(detail.data.event.available, 1);
  assert.equal(detail.data.books.reconciled, true);
});

test('G1: 150 concurrent holds on a 40-seat event hand out exactly 40 seats', async () => {
  const event = await createEvent(organiser, 40);
  const results = await Promise.all(
    Array.from({ length: 150 }, (_, i) => hold(i % 2 ? alice : bob, event.id, 1))
  );
  const won = results.filter((r) => r.status === 201);
  assert.equal(won.length, 40);
  assert.equal(results.filter((r) => r.status === 409).length, 110);

  const seats = won.flatMap((r) => r.data.booking.seat_numbers);
  assert.equal(new Set(seats).size, 40, 'no seat handed out twice');

  const detail = await api('GET', `/api/events/${event.id}`, { token: alice });
  assert.equal(detail.data.event.available, 0);
  assert.equal(detail.data.books.reconciled, true);
});

test('G1: the last seat - 30 people at the same instant, exactly one wins', async () => {
  const event = await createEvent(organiser, 1);
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => hold(i % 2 ? alice : bob, event.id, 1)));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 29);
});

test('G1: mixed sizes never go over capacity', async () => {
  const event = await createEvent(organiser, 25);
  const results = await Promise.all(Array.from({ length: 60 }, (_, i) => hold(i % 2 ? alice : bob, event.id, (i % 4) + 1)));
  const taken = results.filter((r) => r.status === 201).reduce((sum, r) => sum + r.data.booking.seat_count, 0);
  assert.ok(taken <= 25, `took ${taken} seats`);
  const detail = await api('GET', `/api/events/${event.id}`, { token: alice });
  assert.equal(detail.data.event.held, taken);
  assert.equal(detail.data.books.reconciled, true);
});

test('G3: 20 concurrent confirms with one key make exactly one booking', async () => {
  const event = await createEvent(organiser, 10);
  const id = (await hold(alice, event.id, 2)).data.booking.id;
  const key = newKey();

  const results = await Promise.all(Array.from({ length: 20 }, () => confirm(alice, id, key)));
  assert.equal(results.filter((r) => r.status === 201).length, 1, 'exactly one first confirm');
  assert.equal(results.filter((r) => r.status === 200 && r.data.replayed).length, 19, 'the rest are replays');
  assert.ok(results.every((r) => r.data.booking.id === id && r.data.booking.status === 'CONFIRMED'));

  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM bookings WHERE event_id = $1 AND status = 'CONFIRMED'`,
    [event.id]
  );
  assert.equal(rows[0].n, 1);

  assert.equal((await confirm(alice, id, newKey())).status, 409, 'a different key on a confirmed booking');
  assert.equal((await confirm(alice, id)).status, 400, 'no key');
  assert.equal((await confirm(alice, id, 'short')).status, 400, 'key too short');

  // The same key cannot be reused for another of Alice's holds
  const other = (await hold(alice, event.id, 1)).data.booking.id;
  assert.equal((await confirm(alice, other, key)).status, 409);
});

test("G4: nobody can confirm, cancel or read another user's booking", async () => {
  const event = await createEvent(organiser, 5);
  const id = (await hold(alice, event.id, 1)).data.booking.id;

  assert.equal((await confirm(bob, id, newKey())).status, 403);
  assert.equal((await api('POST', `/api/bookings/${id}/cancel`, { token: bob })).status, 403);
  assert.equal((await api('GET', `/api/bookings/${id}`, { token: bob })).status, 403);
  assert.equal((await api('POST', `/api/bookings/${id}/cancel`)).status, 401);
  assert.equal((await api('POST', `/api/bookings/${id}/cancel`, { token: 'forged.token.here' })).status, 401);

  const still = await api('GET', `/api/bookings/${id}`, { token: alice });
  assert.equal(still.data.booking.status, 'HELD');
});

test('G2: an expired hold releases its seats and cannot be confirmed', async () => {
  const event = await createEvent(organiser, 4);
  const id = (await hold(alice, event.id, 4)).data.booking.id;
  assert.equal((await hold(bob, event.id, 1)).status, 409, 'sold out while held');

  // Pretend the 2 minutes have passed
  await pool.query(`UPDATE bookings SET expires_at = now() - interval '1 second' WHERE id = $1`, [id]);

  const detail = await api('GET', `/api/events/${event.id}`, { token: bob });
  assert.equal(detail.data.event.available, 4);
  assert.equal(detail.data.books.reconciled, true);

  assert.equal((await confirm(alice, id, newKey())).status, 410);
  assert.equal((await api('GET', `/api/bookings/${id}`, { token: alice })).data.booking.status, 'EXPIRED');
  assert.equal((await hold(bob, event.id, 4)).status, 201, 'released seats can be held again');
});

test('G2: confirm racing the expiry never books an expired hold', async () => {
  const event = await createEvent(organiser, 3);
  const id = (await hold(alice, event.id, 3)).data.booking.id;
  await pool.query(`UPDATE bookings SET expires_at = now() - interval '1 second' WHERE id = $1`, [id]);

  const [c, list] = await Promise.all([confirm(alice, id, newKey()), api('GET', '/api/events', { token: bob })]);
  assert.ok([409, 410].includes(c.status), `got ${c.status}`);
  assert.equal(list.status, 200);
  const detail = await api('GET', `/api/events/${event.id}`, { token: bob });
  assert.equal(detail.data.event.available, 3);
  assert.equal(detail.data.books.reconciled, true);
});
