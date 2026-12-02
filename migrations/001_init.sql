-- Users: normal users and organisers
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'organiser')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Events: available = capacity - active holds - confirmed bookings (G5)
CREATE TABLE IF NOT EXISTS events (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  capacity     INT  NOT NULL CHECK (capacity > 0),
  available    INT  NOT NULL,
  organiser_id INT  NOT NULL REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- G1 safety net: database itself refuses to go below 0 or above capacity
  CONSTRAINT available_in_range CHECK (available >= 0 AND available <= capacity)
);

-- Holds: a hold becomes a booking when confirmed
CREATE TABLE IF NOT EXISTS holds (
  id              SERIAL PRIMARY KEY,
  event_id        INT  NOT NULL REFERENCES events(id),
  user_id         INT  NOT NULL REFERENCES users(id),
  seats           INT  NOT NULL CHECK (seats > 0),
  status          TEXT NOT NULL DEFAULT 'HELD'
                  CHECK (status IN ('HELD', 'CONFIRMED', 'CANCELLED', 'EXPIRED')),
  expires_at      TIMESTAMPTZ NOT NULL,
  idempotency_key TEXT,
  confirmed_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- G3: same user + same key can only ever exist once
  CONSTRAINT unique_idempotency UNIQUE (user_id, idempotency_key)
);

-- Makes "find expired holds" fast
CREATE INDEX IF NOT EXISTS idx_holds_status_expiry ON holds (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_holds_user ON holds (user_id);