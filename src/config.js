'use strict';

const path = require('path');
const crypto = require('crypto');

// Load .env for local development (no-op if the file is missing).
try {
  process.loadEnvFile(path.join(__dirname, '..', '.env'));
} catch {
  /* no .env file */
}

const isProd = process.env.NODE_ENV === 'production';

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return /^(1|true|yes|on)$/i.test(value);
}

let sessionSecret = process.env.SESSION_SECRET || '';
if (!sessionSecret) {
  if (isProd) {
    console.error('SESSION_SECRET must be set in production.');
    process.exit(1);
  }
  sessionSecret = crypto.randomBytes(32).toString('hex');
  console.warn('[config] SESSION_SECRET not set - using a random one (admin sessions end on restart).');
}

// DATABASE_URL may contain the literal placeholder [YOUR-DATABASE-PASSWORD] (as Supabase shows it);
// it is replaced with the URL-encoded DATABASE_PASSWORD so special characters are handled.
const PASSWORD_PLACEHOLDER = '[YOUR-DATABASE-PASSWORD]';
let databaseUrl = (process.env.DATABASE_URL || '').trim();
if (databaseUrl.includes(PASSWORD_PLACEHOLDER)) {
  if (!process.env.DATABASE_PASSWORD) {
    console.error(`DATABASE_URL contains ${PASSWORD_PLACEHOLDER} but DATABASE_PASSWORD is not set.`);
    process.exit(1);
  }
  databaseUrl = databaseUrl.replace(PASSWORD_PLACEHOLDER, encodeURIComponent(process.env.DATABASE_PASSWORD));
}

module.exports = {
  isProd,
  databaseUrl,
  port: Number(process.env.PORT) || 3000,
  dataDir: path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data')),
  adminUser: process.env.ADMIN_USER || '',
  adminPasswordHash: process.env.ADMIN_PASSWORD_HASH || '',
  sessionSecret,
  cookieSecure: bool(process.env.COOKIE_SECURE, isProd),
  // Number of reverse proxies in front of the app (needed for secure cookies and rate limiting by IP).
  trustProxy: process.env.TRUST_PROXY !== undefined && process.env.TRUST_PROXY !== ''
    ? (isNaN(Number(process.env.TRUST_PROXY)) ? process.env.TRUST_PROXY : Number(process.env.TRUST_PROXY))
    : (isProd ? 1 : false),
  cronSchedule: '0 21 * * 0', // Sundays 21:00
  cronTimezone: 'Europe/Dublin',
  staleAfterDays: 8,
  defaultGroup: 'g2', // group tab shown first on the public and admin pages
  groups: [
    { key: 'g1', label: 'Group 1', url: 'https://munsterrugby.sportlomo.com/league/221332/' },
    { key: 'g2', label: 'Group 2', url: 'https://munsterrugby.sportlomo.com/league/221333/' },
  ],
};
