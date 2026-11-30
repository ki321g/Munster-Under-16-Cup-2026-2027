'use strict';

// Loads and checks competition.json (the file you edit to point the site at a different competition).
// Any mistake stops the app at start-up with a plain message instead of failing later in odd ways.

const path = require('path');

const file = path.join(__dirname, '..', 'competition.json');
// Static require so serverless bundlers include the file.
const raw = require('../competition.json');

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

if (!Array.isArray(raw.groups) || raw.groups.length === 0) fail('"groups" must be a list with at least one group.');

const seen = new Set();
const groups = raw.groups.map((g, i) => {
  const where = `groups[${i}]`;
  if (!g || typeof g !== 'object') fail(`${where} must be an object with key, label and url.`);
  const key = text(g.key, `${where}.key`);
  if (!/^[a-z][a-z0-9]{0,19}$/.test(key)) fail(`${where}.key "${key}" must be lower-case letters/digits, starting with a letter (e.g. "g1").`);
  if (key === 'ko') fail(`${where}.key cannot be "ko" (reserved for the knockout tab).`);
  if (seen.has(key)) fail(`${where}.key "${key}" is used twice. Keys must be unique.`);
  seen.add(key);
  return { key, label: text(g.label, `${where}.label`), url: httpsUrl(g.url, `${where}.url`) };
});

const defaultGroup = raw.defaultGroup === undefined || raw.defaultGroup === '' ? groups[0].key : text(raw.defaultGroup, 'defaultGroup');
if (!seen.has(defaultGroup)) fail(`"defaultGroup" is "${defaultGroup}" but no group has that key. Use one of: ${[...seen].join(', ')}.`);

const title = text(raw.title, 'title');

module.exports = {
  site: {
    title,
    tagline: text(raw.tagline, 'tagline', ''),
    badge: text(raw.badge, 'badge', title.slice(0, 3).toUpperCase()).slice(0, 4),
    sourceName: text(raw.sourceName, 'sourceName', ''),
    sourceUrl: raw.sourceUrl ? httpsUrl(raw.sourceUrl, 'sourceUrl') : '',
  },
  groups,
  defaultGroup,
  // Whether the knockout tab is shown until an admin switches it on or off in the admin page.
  showKnockoutDefault: raw.showKnockout !== false,
};
