# SeatRush – Event Booking Backend

A ticket-booking backend for events where seats are limited and many people try to book at the same instant.
A user **holds** seats for a short time (2 minutes by default), then **confirms** the hold. Holds that are not confirmed expire and the seats go back on sale. The database guarantees that a seat is never sold twice.

- **Live URL:** https://seatrush-19an.onrender.com  (health check: `/api/health`)
- **Stack:** Node.js 18+, Express, PostgreSQL (Neon), `pg`, JWT auth, bcrypt
- A web UI (served at `/`): landing page, live event list with search/filters, a **live seat map** per event, hold countdown, one-tap confirm, and a My Tickets page.

---

## How each guarantee is met

| # | Guarantee | How it is enforced |
|---|-----------|--------------------|
| G1 | **No oversell** | Every seat is its own row in `seats` (PK `event_id, seat_no`) with one `booking_id`. A hold runs one `UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED LIMIT n)` that can only take rows that are still `AVAILABLE`. If fewer than `n` rows were updated, the transaction rolls back. A `CHECK` constraint ties `status` and `booking_id` together. There is no counter that can drift. |
| G2 | **Holds auto-release on TTL** | Each hold has `expires_at`. Expired holds are released (a) **on read** at the start of every hold / event read, and (b) by a **background sweeper** every 15 s. Both use one SQL statement that marks the booking `EXPIRED` and frees its seats together. Confirming an expired hold returns **410 Gone**. |
| G3 | **Idempotent confirm** | `POST /api/bookings/:id/confirm` needs an `Idempotency-Key` header. The booking row is locked (`FOR UPDATE`), so concurrent confirms queue. The first one stores the key and returns **201**; retries with the same key return the same booking with **200** and `"replayed": true`. A different key on a confirmed booking → 409. `UNIQUE (user_id, idempotency_key)` stops a key being reused on another booking. |
| G4 | **Owner-only confirm / cancel** | The user id comes only from the verified JWT, never from the request body. `lockOwnBooking` loads the row with `FOR UPDATE` and returns **403** if `booking.user_id` is not the caller. No token / forged token → 401. Only organisers can create events. |
| G5 | **Books reconcile** | `GET /api/events/:id` counts seat rows and booking rows separately and returns `books.reconciled`, which is `true` only when `available = capacity − active_holds − confirmed`. Tests assert this after every scenario. |

Other edge cases handled: holding more seats than are left (409, takes nothing), count not an integer / 0 / >10 (400), event already started (409), event in the past or capacity out of range (400), cancel twice (safe, `changed:false`), confirm after cancel (409), duplicate email (409), oversized body (413), malformed JSON (400), deadlock / serialization failures retried (`40P01`, `40001`). Internal errors never leak SQL details.

---

## API

All routes except signup/login need `Authorization: Bearer <token>`.

| Method | Path | Body | Notes |
|--------|------|------|-------|
| POST | `/api/auth/signup` | `{name, email, password, role}` | role = `user` or `organiser` |
| POST | `/api/auth/login` | `{email, password}` | returns `{token, user}` |
| GET | `/api/auth/me` | | |
| POST | `/api/events` | `{name, venue, starts_at, capacity}` | organiser only |
| GET | `/api/events` | | upcoming events with available / held / booked |
| GET | `/api/events/:id` | | event + `books` reconciliation |
| GET | `/api/events/:id/seats` | | live seat map: `{n, s, mine}` per seat (status only, never other users' ids) |
| POST | `/api/events/:id/holds` | `{count}` | 1–10 seats, 201 or 409 |
| GET | `/api/bookings/mine` | | caller's holds and bookings |
| GET | `/api/bookings/:id` | | owner only |
| POST | `/api/bookings/:id/confirm` | header `Idempotency-Key` (8–100 chars) | 201 first, 200 replay, 410 expired |
| POST | `/api/bookings/:id/cancel` | | owner only, idempotent |
| GET | `/api/health` | | checks DB |

---

## Run locally

Needs Node.js 18+ and a PostgreSQL database (a free Neon database works).

```bash
git clone https://github.com/<you>/event-booking.git
cd event-booking
npm install
cp .env.example .env          # Windows PowerShell: copy .env.example .env
# edit .env: set DATABASE_URL and JWT_SECRET
npm run migrate               # creates the tables
npm start                     # http://localhost:3000
```

## Tests

```bash
npm test                      # 12 end-to-end tests against the real database
npm run test:concurrency      # load test against a running server (default http://localhost:3000)
```

Run the load test against the deployed app:

```bash
BASE_URL=https://<your-app>.onrender.com npm run test:concurrency
# PowerShell:
$env:BASE_URL="https://<your-app>.onrender.com"; npm run test:concurrency
```

What the tests prove:
- 150 concurrent holds on a 40-seat event → exactly 40 succeed, 110 get 409, no seat number repeats.
- 30 people race for the last seat → exactly 1 wins.
- 60 concurrent holds of mixed sizes never exceed capacity.
- 20 concurrent confirms with one key → one 201, nineteen 200 replays, one confirmed booking in the DB.
- Another user cannot read, confirm or cancel your booking (403); no / forged token → 401.
- The seat map needs a login and marks only the caller's own seats as `mine`.
- An expired hold frees its seats, cannot be confirmed (410), and the seats can be held again.
- `books.reconciled` is `true` after every scenario.

---

## Deploy on Render

1. Push the repo to GitHub.
2. Render → **New → Web Service** → connect the repo.
3. **Build command:** `npm install`
4. **Start command:** `npm run migrate && npm start`
5. **Environment variables:** `DATABASE_URL` (Neon connection string), `JWT_SECRET` (long random string). Optional: `HOLD_TTL_SECONDS`.
6. Deploy, then open `https://<your-app>.onrender.com/api/health` → `{"ok":true,"database":"up"}`.

Migrations are tracked in a `schema_migrations` table, so running `npm run migrate` on every start is safe.

---

## Project structure

```
migrations/001_init.sql      tables, constraints, indexes
scripts/migrate.js           runs new migrations in order, one transaction each
scripts/concurrency-test.js  load test against any BASE_URL
src/config.js                all settings from environment variables
src/db.js                    pg connection pool
src/app.js                   express app, routes, error handler
src/server.js                starts the server and the expiry sweeper
src/middleware/auth.js       JWT check (every route except signup/login), organiser check
src/routes/                  auth, events, bookings
src/services/booking.js      hold / confirm / cancel (the seat rules)
src/services/expiry.js       releases expired holds (on read + sweeper)
src/services/tx.js           transaction helper with retry on deadlock
test/api.test.js             end-to-end tests (node:test)
public/                      web UI (plain HTML/CSS/JS, no build step)
```

## Design decisions and trade-offs

- **One row per seat instead of an `available` counter.** A counter must be kept in step with holds and confirms, and any bug lets it drift. Seat rows make overselling impossible by structure and make reconciliation a simple count. Cost: capacity is capped at 5,000 seats per event.
- **`SKIP LOCKED`** lets concurrent holds take different free seats in parallel instead of waiting on each other.
- **Expire-on-read + sweeper**: reads are always correct even if the sweeper is late; the sweeper keeps the numbers tidy when nobody is reading.

## Not done / next steps

- No payment step; confirm is the final step.
- Users cannot pick specific seat numbers (seats are given lowest-number first).
- No rate limiting on login.
- Render free tier sleeps after inactivity, so the first request can take ~30–50 s.
