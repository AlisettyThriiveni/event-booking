# PROMPTS.md — AI usage log

AI tool used: Claude (Anthropic). Every entry below is a real case where I checked the AI's output and had to change something.

---

## 1. 2026-12-03 — Database SSL warning

**What I asked:** How to connect my Node.js app to my Neon Postgres database.

**What the AI gave:** A `pg` Pool using my Neon connection string with `sslmode=require`, and told me to remove `&channel_binding=require` from the URL.

**What was wrong:** Running `npm run migrate` printed a security warning from the `pg` library: `sslmode=require` is treated differently in newer versions, and the AI did not mention it. The setup worked but was not clean.

**What I did instead:** Changed the connection string to `sslmode=verify-full`, which fully verifies the server certificate. Re-ran the migration and confirmed the warning is gone.

**Commit:** https://github.com/AlisettyThriiveni/event-booking/commit/67cf39e