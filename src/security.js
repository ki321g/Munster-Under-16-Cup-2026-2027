'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const config = require('./config');

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Hash to compare against when the username is wrong, so timing does not reveal valid usernames.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 12);

function adminConfigured() {
  return Boolean(config.adminUser && /^\$2[aby]\$\d{2}\$.{53}$/.test(config.adminPasswordHash));
}

async function checkCredentials(username, password) {
  if (!adminConfigured()) return false;
  const userOk = safeEqual(username || '', config.adminUser);
  const passOk = await bcrypt.compare(String(password || ''), userOk ? config.adminPasswordHash : DUMMY_HASH);
  return userOk && passOk;
}

/** Synchroniser-token CSRF: token lives in the signed session cookie, forms echo it as _csrf. */
function csrfToken(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrfToken = req.session.csrf;
  next();
}

function csrfVerify(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const sent = req.body && req.body._csrf;
  if (typeof sent === 'string' && req.session.csrf && safeEqual(sent, req.session.csrf)) return next();
  res.status(403).render('error', { title: 'Forbidden', message: 'Invalid or expired form token. Go back, reload the page and try again.' });
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10, // failed attempts per IP per window
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).render('error', { title: 'Too many attempts', message: 'Too many login attempts. Try again in 15 minutes.' });
  },
});

function requireAdmin(req, res, next) {
  if (req.session && req.session.admin) return next();
  res.redirect('/admin/login');
}

function newSession(req, admin) {
  // Rotate the session contents (and CSRF token) on login/logout to prevent fixation.
  req.session = { csrf: crypto.randomBytes(24).toString('hex'), admin: admin || undefined };
}

module.exports = { adminConfigured, checkCredentials, csrfToken, csrfVerify, loginLimiter, requireAdmin, newSession };
