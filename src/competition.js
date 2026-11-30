'use strict';

// Loads and checks competition.json: the site name and the list of tournaments shown on the site.
// Any mistake stops the app at start-up with a plain message instead of failing later in odd ways.

const fs = require('fs');
const path = require('path');

const file = process.env.COMPETITION_FILE || path.join(__dirname, '..', 'competition.json');
// Static require by default so serverless bundlers include the file. COMPETITION_FILE is for tests.
const raw = process.env.COMPETITION_FILE ? JSON.parse(fs.readFileSync(file, 'utf8')) : require('../competition.json');

// Tournament keys become web addresses (/u16), so they must not clash with the app's own pages.
const RESERVED = new Set(['admin', 'cron', 'healthz', 'login', 'logout', 'api', 'static', 'public', 'assets']);

function fail(message) {
  console.error(`competition.json: ${message}`);
  console.error(`Fix the file at ${file} and start again.`);
  process.exit(1);
}

function text(value, name, fallback) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    fail(`"${name}" is required.`);
  }
  if (typeof value !== 'string') fail(`"${name}" must be text.`);
  return value.trim();
}

function httpsUrl(value, name) {
  const url = text(value, name);
  try {
    if (new URL(url).protocol !== 'https:') throw new Error('not https');
  } catch {
    fail(`"${name}" must be a full https:// address. Got: ${url}`);
  }
  return url;
}

function parseGroups(list, where) {
  if (!Array.isArray(list) || list.length === 0) fail(`${where}.groups must be a list with at least one group.`);
  const seen = new Set();
  return list.map((g, i) => {
    const at = `${where}.groups[${i}]`;
    if (!g || typeof g !== 'object') fail(`${at} must be an object with key, label and url.`);
    const key = text(g.key, `${at}.key`);
    if (!/^[a-z][a-z0-9]{0,19}$/.test(key)) fail(`${at}.key "${key}" must be lower-case letters/digits, starting with a letter (e.g. "g1").`);
    if (key === 'ko') fail(`${at}.key cannot be "ko" (reserved for the knockout tab).`);
    if (seen.has(key)) fail(`${at}.key "${key}" is used twice in this tournament. Keys must be unique.`);
    seen.add(key);
    return { key, label: text(g.label, `${at}.label`), url: httpsUrl(g.url, `${at}.url`) };
  });
}

// Older single-tournament files (title/groups at the top level) still work.
let list = raw.tournaments;
let siteRaw = raw.site || {};
if (!list && raw.groups) {
  list = [{ key: raw.key || 'main', title: raw.title, label: raw.badge, defaultGroup: raw.defaultGroup, showKnockout: raw.showKnockout, groups: raw.groups }];
  siteRaw = { title: raw.title, tagline: raw.tagline, badge: raw.badge, sourceName: raw.sourceName, sourceUrl: raw.sourceUrl };
}
if (!Array.isArray(list) || list.length === 0) fail('"tournaments" must be a list with at least one tournament.');

const keys = new Set();
const tournaments = list.map((t, i) => {
  const where = `tournaments[${i}]`;
  if (!t || typeof t !== 'object') fail(`${where} must be an object with key, title and groups.`);
  const key = text(t.key, `${where}.key`);
  if (!/^[a-z][a-z0-9-]{0,19}$/.test(key)) fail(`${where}.key "${key}" must be lower-case letters, digits or dashes, starting with a letter (e.g. "u16").`);
  if (RESERVED.has(key)) fail(`${where}.key "${key}" is reserved by the app. Pick another.`);
  if (keys.has(key)) fail(`${where}.key "${key}" is used twice. Tournament keys must be unique.`);
  keys.add(key);

  const title = text(t.title, `${where}.title`);
  const groups = parseGroups(t.groups, where);
  const groupKeys = groups.map((g) => g.key);
  const defaultGroup = t.defaultGroup === undefined || t.defaultGroup === '' ? groupKeys[0] : text(t.defaultGroup, `${where}.defaultGroup`);
  if (!groupKeys.includes(defaultGroup)) fail(`${where}.defaultGroup is "${defaultGroup}" but no group has that key. Use one of: ${groupKeys.join(', ')}.`);

  return {
    key,
    title,
    label: text(t.label, `${where}.label`, title), // short name used in the tournament switcher
    groups,
    defaultGroup,
    // Whether the knockout tab is shown until an admin uses the switch in the admin page.
    showKnockoutDefault: t.showKnockout !== false,
  };
});

const defaultTournament = raw.defaultTournament === undefined || raw.defaultTournament === '' ? tournaments[0].key : text(raw.defaultTournament, 'defaultTournament');
if (!keys.has(defaultTournament)) fail(`"defaultTournament" is "${defaultTournament}" but no tournament has that key. Use one of: ${[...keys].join(', ')}.`);

const siteTitle = text(siteRaw.title, 'site.title', tournaments[0].title);

module.exports = {
  site: {
    title: siteTitle,
    tagline: text(siteRaw.tagline, 'site.tagline', ''),
    badge: text(siteRaw.badge, 'site.badge', siteTitle.slice(0, 3).toUpperCase()).slice(0, 4),
    sourceName: text(siteRaw.sourceName, 'site.sourceName', ''),
    sourceUrl: siteRaw.sourceUrl ? httpsUrl(siteRaw.sourceUrl, 'site.sourceUrl') : '',
  },
  tournaments,
  defaultTournament,
};
