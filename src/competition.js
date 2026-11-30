'use strict';

// Loads and checks competition.json: the site name, plus the STARTING list of tournaments.
// The tournament list is copied into the data store the first time the site runs with none stored;
// after that it is managed from the admin area (Tournaments) and this file's list is no longer read.
// Any mistake stops the app at start-up with a plain message instead of failing later in odd ways.

const fs = require('fs');
const path = require('path');
const { checkTournament } = require('./tournaments');

const file = process.env.COMPETITION_FILE || path.join(__dirname, '..', 'competition.json');
// Static require by default so serverless bundlers include the file. COMPETITION_FILE is for tests.
const raw = process.env.COMPETITION_FILE ? JSON.parse(fs.readFileSync(file, 'utf8')) : require('../competition.json');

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
  const { value, errors } = checkTournament(t);
  if (errors.length) fail(`tournaments[${i}]: ${errors[0]}`);
  if (keys.has(value.key)) fail(`tournaments[${i}].key "${value.key}" is used twice. Tournament keys must be unique.`);
  keys.add(value.key);
  return value;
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
  // Starting list only: see the note at the top of this file.
  seed: { defaultTournament, tournaments },
};
