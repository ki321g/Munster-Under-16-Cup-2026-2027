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

// Supabase storage (optional). Both must be set together; the secret key is server-side only.
const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const supabaseKey = (process.env.SUPABASE_SECRET_KEY || '').trim();
if (Boolean(supabaseUrl) !== Boolean(supabaseKey)) {
  console.error('Set both SUPABASE_URL and SUPABASE_SECRET_KEY, or neither (to use the local JSON file).');
  process.exit(1);
}
if (supabaseUrl && !supabaseUrl.startsWith('https://')) {
  console.error('SUPABASE_URL must start with https://');
  process.exit(1);
}

const supabaseTable = (process.env.SUPABASE_TABLE || 'u16cup_state').trim();
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(supabaseTable)) {
  console.error('SUPABASE_TABLE must be a plain table name: lower-case letters, digits and underscores.');
  process.exit(1);
}

const competition = require('./competition');

const sourceHosts = (process.env.SOURCE_HOSTS || 'sportlomo.com')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

module.exports = {
  isProd,
  supabaseUrl,
  supabaseKey,
  // Token for GET /cron/fetch (external schedulers). Endpoint is disabled when empty.
  cronSecret: (process.env.CRON_SECRET || '').trim(),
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
  cronSchedule: '0 21 * * *', // every night at 21:00
  cronTimezone: 'Europe/Dublin',
  staleAfterDays: 2, // fetch on start-up when the last successful fetch is older than this
  // Site name etc. come from competition.json in the project root (see src/competition.js).
  site: competition.site,
  // Starting tournament list, used only while the data store has none. The live list is in the
  // store (doc.catalog) and is managed from the admin area.
  seed: competition.seed,
  // Sites the server may fetch group pages from, for addresses typed into the admin area.
  // A host matches when it equals an entry or is a sub-domain of it.
  sourceHosts,
  // Supabase table holding the data. Give each site its own table when several share one Supabase project.
  supabaseTable,
};
