'use strict';

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieSession = require('cookie-session');
const cron = require('node-cron');

const config = require('./src/config');
const store = require('./src/store');
const helpers = require('./src/helpers');
const sec = require('./src/security');
const { runFetch, staleTournaments } = require('./src/fetchJob');

const app = express();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      // Only force HTTPS sub-requests in production (breaks plain-http localhost in some browsers).
      upgradeInsecureRequests: config.isProd ? [] : null,
    },
  },
  strictTransportSecurity: config.isProd,
}));

app.use(express.static(path.join(__dirname, 'public'), { maxAge: config.isProd ? '1h' : 0 }));
app.use(express.urlencoded({ extended: false, limit: '50kb' }));
app.use(cookieSession({
  name: 'u16cup',
  secret: config.sessionSecret,
  httpOnly: true,
  sameSite: 'lax',
  secure: config.cookieSecure,
  maxAge: 8 * 60 * 60 * 1000,
}));

app.use((req, res, next) => {
  res.locals.h = helpers;
  res.locals.isAdmin = Boolean(req.session && req.session.admin);
  res.locals.csrfToken = (req.session && req.session.csrf) || ''; // for the header log-out form
  res.locals.flash = null;
  res.locals.site = config.site; // replaced below once the store has been read
  next();
});

// Every page shows the site name and the tournament menu, both kept in the store,
// so it is read once per request here and reused by the routes (req.doc).
const NO_STORE = new Set(['/healthz', '/cron/fetch']);
app.use(async (req, res, next) => {
  if (NO_STORE.has(req.path)) return next();
  req.doc = await store.read();
  res.locals.site = req.doc.site;
  next();
});

app.use('/', require('./src/routes/public'));
app.use('/admin', require('./src/routes/admin'));

app.use((req, res) => {
  res.status(404).render('error', { title: 'Not found', message: 'Page not found.' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { title: 'Error', message: 'Something went wrong.' });
});

function start() {
  return app.listen(config.port, () => {
  console.log(`${config.site.title} listening on http://localhost:${config.port}`);
  console.log(`Storage: ${store.name}`);
  if (!sec.adminConfigured()) {
    console.warn('[config] ADMIN_USER / ADMIN_PASSWORD_HASH not set (or hash invalid) - admin login is disabled.');
  }

  cron.schedule(config.cronSchedule, () => {
    runFetch('cron').catch((err) => console.error('[fetch:cron]', err));
  }, { timezone: config.cronTimezone });

  staleTournaments()
    .then((keys) => (keys.length ? runFetch('startup', keys) : null))
    .catch((err) => console.error('[fetch:startup]', err.message));
  });
}

// Run directly (npm start) -> listen. When imported (tests, serverless wrappers) just export the app.
if (require.main === module) start();

module.exports = app;
