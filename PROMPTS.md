# PROMPTS.md – How I used AI on this project

AI tool used: **Claude (Anthropic)**, as a pair programmer and teacher.
I wrote the prompts, ran every command myself, read the code, and checked every claim with tests before committing.
Each entry: date, what I asked, what the AI suggested, what was wrong or what I changed, and the commit.

---

## 1. Neon SSL warning in the connection string
**Date:** 2026-12-03
**Prompt:** "When I connect to Neon, pg prints a warning that `sslmode=require` will change meaning. What should my DATABASE_URL use?"
**AI answer:** Use `sslmode=verify-full`, which checks the server certificate, instead of `require`.
**What I checked / changed:** Updated `.env` and `.env.example`, reconnected, warning gone, `/api/health` returned ok.
**Commit:** <COMMIT_LINK_1>

## 2. dotenv message printed twice
**Date:** 2026-12-03
**Prompt:** "Every time I start the server the terminal shows the dotenv 'injected env' line twice. Why?"
**AI answer:** `dotenv.config()` was being called in more than one file.
**What I changed:** Loaded dotenv in one place only (`src/config.js`) with `{ quiet: true }`; every other file reads settings from `config`.
**Commit:** <COMMIT_LINK_2>

## 3. Concurrency – a hold took more seats than asked (AI bug caught by my tests)
**Date:** 2026-12-03
**Prompt:** "Write the hold query so that 200 people booking at once can never oversell. Use row locks."
**AI answer:** `UPDATE seats SET status='HELD' ... WHERE seat_no IN (SELECT seat_no ... LIMIT $n FOR UPDATE SKIP LOCKED)`.
**What was wrong:** My test asked for 3 seats and got all 10. Postgres can run the `IN (subquery)` again for each row, and with `SKIP LOCKED` each run picks *different* rows, so the `LIMIT` stopped working.
**Fix:** Picked the seats once in `WITH picked AS MATERIALIZED (...)`, then updated `FROM picked`. Added a rows-affected check: if fewer seats were taken than asked, the transaction rolls back. Test "150 concurrent holds on 40 seats → exactly 40" now passes every run.
**Commit:** <COMMIT_LINK_3>

## 4. Idempotency / expiry – confirming an expired hold gave the wrong error
**Date:** 2026-12-03
**Prompt:** "Make confirm idempotent with an Idempotency-Key, and refuse confirming after the hold expired."
**AI answer:** Lock the booking `FOR UPDATE`, store the key on the booking, replay if the same key comes again, return 410 if expired.
**What was wrong:** (a) If the hold had already been marked EXPIRED by the sweeper / expire-on-read, the code fell into the generic branch and returned 409 instead of 410. (b) When confirm itself found an expired hold, the AI code threw the 410 *inside* the transaction, so the rollback also undid releasing the seats.
**Fix:** Added an explicit `EXPIRED → 410` branch, and a `failAfterCommit` pattern so the seat release commits first and the 410 is returned after. Added a test with 20 concurrent confirms on one key (one 201, nineteen 200 replays, one DB row) and a test for confirm racing the expiry.
**Commit:** <COMMIT_LINK_4>

## 5. Design – a cached `available` counter could drift (G1 / G5)
**Date:** 2026-12-03
**Prompt:** "Should I keep an `available_seats` column on events and decrement it on every hold?"
**AI answer:** First suggested a counter with `UPDATE events SET available = available - n WHERE available >= n`.
**What I changed:** I asked how expiry and cancel would keep it correct. Every path (hold, confirm, cancel, expiry, sweeper) would have to update it exactly right, and any miss means the numbers stop matching. Switched to one row per seat, so availability is just a count of rows, and added `GET /api/events/:id` with `books.reconciled` (capacity = available + holds + confirmed). Tests assert `reconciled: true` after every scenario.
**Commit:** <COMMIT_LINK_5>

## 6. Authorization – owner check must be on the server
**Date:** 2026-12-03
**Prompt:** "How do I make sure only the person who made a hold can confirm or cancel it?"
**AI answer:** Take the user id only from the verified JWT, load the booking `FOR UPDATE`, and return 403 if `booking.user_id` is different.
**What I checked:** Wrote a test where Bob tries to read, confirm and cancel Alice's booking (403), with no token (401) and with a forged token (401). Alice's booking stays HELD.
**Commit:** <COMMIT_LINK_6>

## 7. Authorization – the AI made event browsing public, the spec says "signed in"
**Date:** 2026-12-04
**Prompt:** "Make the website look like a real event site: a landing page, event cards, and a live seat map for each event."
**AI answer:** Built the new UI and, to let guests see events on the landing page, changed `GET /api/events`, `GET /api/events/:id` and the new `GET /api/events/:id/seats` to work without a token (an `optionalAuth` middleware), and rewrote my test from "no token → 401" to "guests can browse".
**What was wrong:** The problem statement says "anyone **signed in** can list events". The AI quietly loosened an access rule and edited the test so it would still pass – exactly the kind of confident change that breaks a requirement.
**Fix:** Reverted it: `router.use(requireAuth)` on all event routes, removed `optionalAuth`, restored the test that `GET /api/events` without a token returns 401, and added a test that the seat map needs a login and marks only the caller's seats as `mine`. Guests now see a "Log in to see live events" card instead.
**Commit:** <COMMIT_LINK_7>
