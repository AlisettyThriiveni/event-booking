// Sign up, log in, and "who am I"
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const config = require('../config');
const { HttpError } = require('../errors');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function makeToken(user) {
  return jwt.sign({ sub: String(user.id), role: user.role, name: user.name }, config.jwtSecret, {
    expiresIn: '12h',
  });
}

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, role: u.role };
}

router.post('/signup', async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const role = req.body.role === 'organiser' ? 'organiser' : 'user';

    if (!name || name.length > 100) throw new HttpError(400, 'Name is required (max 100 characters)');
    if (!EMAIL_RE.test(email) || email.length > 200) throw new HttpError(400, 'A valid email is required');
    if (password.length < 8 || password.length > 72) {
      throw new HttpError(400, 'Password must be 8 to 72 characters');
    }

    const hash = await bcrypt.hash(password, 10);

    // ON CONFLICT: if two signups with the same email arrive together,
    // the database lets only one in - no check-then-insert race.
    const { rows } = await pool.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO NOTHING
       RETURNING id, name, email, role`,
      [name, email, hash, role]
    );
    if (rows.length === 0) throw new HttpError(409, 'An account with this email already exists');

    res.status(201).json({ token: makeToken(rows[0]), user: publicUser(rows[0]) });
  } catch (err) {
    next(err);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
    const user = rows[0];
    const ok = user && (await bcrypt.compare(password, user.password_hash));
    // Same message for wrong email or wrong password, so attackers can't find valid emails
    if (!ok) throw new HttpError(401, 'Wrong email or password');

    res.json({ token: makeToken(user), user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT id, name, email, role FROM users WHERE id = $1', [req.user.id]);
    if (rows.length === 0) throw new HttpError(404, 'User not found');
    res.json({ user: rows[0] });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
