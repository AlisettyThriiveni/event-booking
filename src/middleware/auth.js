// Checks the login token on protected routes
const jwt = require('jsonwebtoken');
const config = require('../config');
const { HttpError } = require('../errors');

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return next(new HttpError(401, 'Please log in'));
  }
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    // The user id comes from the signed token, never from the request body,
    // so nobody can act as another user (base for G4).
    req.user = { id: Number(payload.sub), role: payload.role, name: payload.name };
    next();
  } catch {
    next(new HttpError(401, 'Session expired, please log in again'));
  }
}

function requireOrganiser(req, res, next) {
  if (req.user.role !== 'organiser') {
    return next(new HttpError(403, 'Only organisers can create events'));
  }
  next();
}

module.exports = { requireAuth, requireOrganiser };
