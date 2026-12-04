-- Event booking schema.
--
-- Key idea: one row per seat. A seat row can point at only ONE booking at a
-- time (seats.booking_id is a single column), so the database itself makes it
-- impossible to hand the same seat to two people. To oversell you would need
-- more seat rows than the capacity, and those rows are created once, together
-- with the event, in one transaction.

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'organiser')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE events (
  id           SERIAL PRIMARY KEY,
  organiser_id INT  NOT NULL REFERENCES users(id),
  name         TEXT NOT NULL,
  venue        TEXT NOT NULL DEFAULT '',
  starts_at    TIMESTAMPTZ NOT NULL,
  capacity     INT  NOT NULL CHECK (capacity BETWEEN 1 AND 5000),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_events_starts_at ON events (starts_at);

-- A booking row is a hold (status HELD) until it is confirmed.
-- CANCELLED and EXPIRED rows are kept as history.
CREATE TABLE bookings (
  id              SERIAL PRIMARY KEY,
  event_id        INT  NOT NULL REFERENCES events(id),
  user_id         INT  NOT NULL REFERENCES users(id),
  seat_count      INT  NOT NULL CHECK (seat_count BETWEEN 1 AND 10),
  seat_numbers    INT[] NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL DEFAULT 'HELD'
                  CHECK (status IN ('HELD', 'CONFIRMED', 'CANCELLED', 'EXPIRED')),
  expires_at      TIMESTAMPTZ NOT NULL,
  idempotency_key TEXT,
  confirmed_at    TIMESTAMPTZ,
  ended_at        TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- G3: one idempotency key can belong to only one booking per user
  CONSTRAINT bookings_idempotency_unique UNIQUE (user_id, idempotency_key),
  CONSTRAINT confirmed_has_key CHECK (status <> 'CONFIRMED' OR idempotency_key IS NOT NULL)
);
CREATE INDEX idx_bookings_held_expiry ON bookings (expires_at) WHERE status = 'HELD';
CREATE INDEX idx_bookings_user ON bookings (user_id, created_at DESC);
CREATE INDEX idx_bookings_event ON bookings (event_id);

-- One row per seat of the event
CREATE TABLE seats (
  event_id   INT  NOT NULL REFERENCES events(id),
  seat_no    INT  NOT NULL CHECK (seat_no >= 1),
  status     TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'HELD', 'BOOKED')),
  booking_id INT  REFERENCES bookings(id),
  PRIMARY KEY (event_id, seat_no),
  -- a free seat has no owner, a taken seat always has one
  CONSTRAINT seat_owner_matches_status CHECK ((status = 'AVAILABLE') = (booking_id IS NULL))
);
CREATE INDEX idx_seats_booking ON seats (booking_id) WHERE booking_id IS NOT NULL;
CREATE INDEX idx_seats_free ON seats (event_id, seat_no) WHERE status = 'AVAILABLE';
