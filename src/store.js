'use strict';

const fs = require('fs');
const path = require('path');
const config = require('./config');

const file = path.join(config.dataDir, 'data.json');
let cache = null;

function emptyData() {
  const groups = {};
  for (const g of config.groups) {
    groups[g.key] = { key: g.key, name: '', fixtures: [], standings: [], standingsLocked: false };
  }
  return { version: 1, lastFetchAt: null, lastFetchAttemptAt: null, lastFetchError: null, groups };
}

function load() {
  if (cache) return cache;
  let data = emptyData();
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    data = { ...data, ...stored, groups: { ...data.groups, ...(stored.groups || {}) } };
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Keep the unreadable file for inspection rather than silently overwriting it.
      const backup = `${file}.corrupt-${Date.now()}`;
      try { fs.renameSync(file, backup); } catch { /* ignore */ }
      console.error(`[store] Could not read ${file} (${err.message}). Moved to ${backup}; starting empty.`);
    }
  }
  cache = data;
  return cache;
}

/** Atomic write: temp file then rename, so a crash never leaves a half-written data.json. */
function save() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
  fs.renameSync(tmp, file);
}

function findFixture(id) {
  const data = load();
  for (const group of Object.values(data.groups)) {
    const fixture = group.fixtures.find((f) => f.id === id);
    if (fixture) return { group, fixture };
  }
  return null;
}

module.exports = { load, save, findFixture, file };
