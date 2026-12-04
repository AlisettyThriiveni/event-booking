// Load test against a running server - the same kind of test the judges run.
// Usage:
//   npm run test:concurrency                                  (local server)
//   BASE_URL=https://your-app.onrender.com npm run test:concurrency
// PowerShell:
//   $env:BASE_URL="https://your-app.onrender.com"; npm run test:concurrency
const { randomUUID } = require('node:crypto');

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const SEATS = 40;
const REQUESTS = 200;
const run = randomUUID().slice(0, 8);
let failed = false;

async function api(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

function check(label, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed = true;
}

async function signup(name, role = 'user') {
  const r = await api('POST', '/api/auth/signup', {
    body: { name, email: `${name}-${run}@load.test`, password: 'password123', role },
  });
  if (r.status !== 201) throw new Error(`signup failed: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.token;
}

async function newEvent(token, capacity) {
  const r = await api('POST', '/api/events', {
    token,
    body: {
      name: `Load Test ${run}`,
      venue: 'Load Test Hall',
      starts_at: new Date(Date.now() + 86400000).toISOString(),
      capacity,
    },
  });
  if (r.status !== 201) throw new Error(`event failed: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data.event;
}

async function main() {
  console.log(`Target: ${BASE}\n`);
  const organiser = await signup('org', 'organiser');
  const users = await Promise.all(Array.from({ length: 10 }, (_, i) => signup(`u${i}`)));

  // 1. Rush: 200 people, 1 seat each, on a 40-seat event
  const event = await newEvent(organiser, SEATS);
  const t0 = Date.now();
  const rush = await Promise.all(
    Array.from({ length: REQUESTS }, (_, i) =>
      api('POST', `/api/events/${event.id}/holds`, { token: users[i % 10], body: { count: 1 } })
    )
  );
  const won = rush.filter((r) => r.status === 201);
  const seats = won.flatMap((r) => r.data.booking.seat_numbers);
  console.log(`${REQUESTS} concurrent holds finished in ${Date.now() - t0} ms`);
  check(`exactly ${SEATS} holds succeed`, won.length === SEATS, `${won.length} succeeded`);
  check('every other request got 409', rush.filter((r) => r.status === 409).length === REQUESTS - SEATS);
  check('no seat handed out twice', new Set(seats).size === seats.length);

  const detail = await api('GET', `/api/events/${event.id}`, { token: organiser });
  check('books reconcile', detail.data.books.reconciled === true, JSON.stringify(detail.data.books));

  // 2. The last seat: 50 people at the same instant
  const event2 = await newEvent(organiser, 1);
  const lastSeat = await Promise.all(
    Array.from({ length: 50 }, (_, i) =>
      api('POST', `/api/events/${event2.id}/holds`, { token: users[i % 10], body: { count: 1 } })
    )
  );
  check('50 racing for the last seat -> exactly 1 winner', lastSeat.filter((r) => r.status === 201).length === 1);

  // 3. Confirm retried 20 times at once with the same key
  const hold = won[0];
  const holdIndex = rush.indexOf(hold); // request i was sent by users[i % 10]
  const holdOwnerToken = users[holdIndex % 10];
  const key = `load-${randomUUID()}`;
  const confirms = await Promise.all(
    Array.from({ length: 20 }, () =>
      api('POST', `/api/bookings/${hold.data.booking.id}/confirm`, {
        token: holdOwnerToken,
        headers: { 'Idempotency-Key': key },
      })
    )
  );
  const ids = new Set(confirms.map((r) => r.data.booking && r.data.booking.id));
  check('20 retried confirms -> one booking', confirms.filter((r) => r.status === 201).length === 1 && ids.size === 1);

  // 4. Someone else tries to cancel it
  const stranger = users[(holdIndex + 1) % 10];
  const steal = await api('POST', `/api/bookings/${hold.data.booking.id}/cancel`, { token: stranger });
  check("another user cannot cancel it (403)", steal.status === 403);

  console.log(failed ? '\nSOME CHECKS FAILED' : '\nALL CHECKS PASSED');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
