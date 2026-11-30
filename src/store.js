'use strict';

// Storage with two interchangeable backends behind one async API:
//   - Supabase (HTTPS API) when SUPABASE_URL is set: the whole dataset is one JSONB row.
//   - JSON file in DATA_DIR otherwise (handy for local development).
//
//   read()      -> fresh copy of the data
//   update(fn)  -> runs fn(data) under a lock, saves, returns fn's result
//
// Nothing is cached between calls, so this is safe when several server instances share the database.

const fs = require('fs');
const path = require('path');
const config = require('./config');
const { defaultKnockout } = require('./knockout');
const { readCatalog } = require('./tournaments');

// Document shape: { version: 2, site, catalog, tournaments: { <tournamentKey>: tournamentData } }
// site:            { title, tagline, badge, ... } shown in the header; editable in the admin area.
// catalog:         { defaultTournament, tournaments: [{ key, title, label, defaultGroup, showKnockout, groups }] }
//                  the list of tournaments shown on the site, managed from the admin area.
//                  Seeded from competition.json while none is stored.
// tournamentData:  { lastFetchAt, lastFetchAttemptAt, lastFetchError, groups, knockout, settings }

function emptyTournament(t) {
  const groups = {};
  for (const g of t.groups) {
    groups[g.key] = { key: g.key, name: '', fixtures: [], standings: [], standingsLocked: false };
  }
  return {
    lastFetchAt: null, lastFetchAttemptAt: null, lastFetchError: null, groups,
    knockout: defaultKnockout(t),
    settings: { showKnockout: t.showKnockout },
  };
}

function normaliseTournament(t, stored) {
  const data = emptyTournament(t);
  if (!stored || typeof stored !== 'object') return data;
  return {
    ...data,
    ...stored,
    groups: { ...data.groups, ...(stored.groups || {}) },
    knockout: stored.knockout && Array.isArray(stored.knockout.rounds) ? stored.knockout : defaultKnockout(t),
    // Until an admin flips the switch, the tournament's own default applies.
    settings: { ...data.settings, ...(stored.settings || {}) },
  };
}

/**
 * Site name, tagline and badge: editable in the admin area and kept in the store.
 * competition.json supplies the values until an admin saves their own.
 */
function readSite(stored) {
  const site = { ...config.site };
  const s = stored && typeof stored === 'object' ? stored : {};
  if (typeof s.title === 'string' && s.title.trim()) site.title = s.title.trim().slice(0, 40);
  if (typeof s.tagline === 'string') site.tagline = s.tagline.trim().slice(0, 60);
  if (typeof s.badge === 'string' && s.badge.trim()) site.badge = s.badge.trim().slice(0, 4);
  return site;
}

function emptyData() {
  return normalise(null);
}

function normalise(stored) {
  const source = stored && typeof stored === 'object' ? stored : {};
  const catalog = readCatalog(source.catalog, config.seed);
  let saved = source.tournaments;
  if (!saved && source.groups) {
    // Document from before multi-tournament support: it belongs to the tournament whose groups it
    // holds (or the default tournament). It is rewritten in the new shape on the next save.
    const owner = catalog.tournaments.find((t) => t.groups.every((g) => source.groups[g.key]))
      || catalog.tournaments.find((t) => t.key === catalog.defaultTournament);
    saved = { [owner.key]: source };
  }
  saved = saved || {};
  const tournaments = {};
  for (const t of catalog.tournaments) tournaments[t.key] = normaliseTournament(t, saved[t.key]);
  // Keep data of tournaments removed from the list, so adding one back with the same key restores it.
  for (const key of Object.keys(saved)) {
    if (!tournaments[key]) tournaments[key] = saved[key];
  }
  return { version: 2, site: readSite(source.site), catalog, tournaments };
}

/** Definition of one tournament from the stored list, or null. */
function findTournament(doc, key) {
  return doc.catalog.tournaments.find((t) => t.key === key) || null;
}

function findFixture(data, id) {
  for (const group of Object.values(data.groups)) {
    const fixture = group.fixtures.find((f) => f.id === id);
    if (fixture) return { group, fixture };
  }
  return null;
}

// ---------- JSON file backend ----------

const file = path.join(config.dataDir, 'data.json');

function readFile() {
  try {
    return normalise(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Keep the unreadable file for inspection rather than silently overwriting it.
      const backup = `${file}.corrupt-${Date.now()}`;
      try { fs.renameSync(file, backup); } catch { /* ignore */ }
      console.error(`[store] Could not read ${file} (${err.message}). Moved to ${backup}; starting empty.`);
    }
    return emptyData();
  }
}

function fileBackend() {
  let chain = Promise.resolve(); // serialises updates within this process
  return {
    name: `JSON file ${file}`,
    async read() {
      return readFile();
    },
    update(fn) {
      const run = chain.then(async () => {
        const data = readFile();
        const result = await fn(data);
        fs.mkdirSync(config.dataDir, { recursive: true });
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2)); // temp file + rename = atomic write
        fs.renameSync(tmp, file);
        return result;
      });
      chain = run.catch(() => {});
      return run;
    },
    async close() {},
  };
}

// ---------- Supabase backend (HTTPS REST API) ----------
// Plain HTTPS, so it works on IPv4-only and serverless hosts and through firewalls that block the Postgres port.
// The table must exist first: see db/schema.sql.

const TABLE = config.supabaseTable;

class StoreError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function supabaseBackend(baseUrl, key) {
  const root = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  const endpoint = `${root}/rest/v1/${TABLE}`;

  async function call(method, query, body, prefer) {
    const headers = { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;
    let res;
    try {
      res = await fetch(`${endpoint}${query}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      throw new StoreError(`Could not reach Supabase (${err.cause ? err.cause.code || err.cause.message : err.message}).`, 'UNREACHABLE');
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
    if (res.ok) return json;

    const detail = (json && (json.message || json.error)) || text.slice(0, 200);
    if (res.status === 404 || (json && ['PGRST205', '42P01'].includes(json.code))) {
      throw new StoreError(`Table "${TABLE}" not found. Create it by running db/schema.sql in the Supabase SQL editor (use the same table name there).`, 'NO_TABLE');
    }
    if (res.status === 401 || res.status === 403) {
      throw new StoreError(`Supabase rejected the key (${res.status}): ${detail}. SUPABASE_SECRET_KEY must be the secret (service role) key, not the publishable key.`, 'BAD_KEY');
    }
    throw new StoreError(`Supabase error ${res.status}: ${detail}`, 'HTTP_' + res.status);
  }

  async function fetchRow() {
    let rows = await call('GET', '?id=eq.1&select=data,version');
    if (!rows.length) {
      // First run: seed from a local data.json if there is one, so existing admin edits carry over.
      const seed = fs.existsSync(file) ? readFile() : emptyData();
      await call('POST', '', { id: 1, data: seed, version: 0 }, 'resolution=ignore-duplicates,return=minimal');
      rows = await call('GET', '?id=eq.1&select=data,version');
      if (!rows.length) {
        throw new StoreError('Could not read or create the data row. Row level security is probably blocking this key: use the secret key.', 'BAD_KEY');
      }
    }
    return { data: normalise(rows[0].data), version: rows[0].version };
  }

  return {
    name: `Supabase at ${new URL(baseUrl).host}`,
    async read() {
      return (await fetchRow()).data;
    },
    // Optimistic locking: the save only succeeds if nobody else saved since we read.
    // On a conflict, re-read and re-apply fn, so concurrent writers never overwrite each other.
    async update(fn) {
      for (let attempt = 1; attempt <= 6; attempt++) {
        const { data, version } = await fetchRow();
        const result = await fn(data);
        const saved = await call(
          'PATCH',
          `?id=eq.1&version=eq.${version}&select=version`,
          { data, version: version + 1, updated_at: new Date().toISOString() },
          'return=representation',
        );
        if (saved.length === 1) return result;
        await new Promise((resolve) => setTimeout(resolve, 40 * attempt));
      }
      throw new StoreError('Could not save: the data kept changing underneath. Try again.', 'CONFLICT');
    },
    async close() {},
  };
}

const backend = config.supabaseUrl ? supabaseBackend(config.supabaseUrl, config.supabaseKey) : fileBackend();

module.exports = {
  name: backend.name,
  usesDatabase: Boolean(config.supabaseUrl),
  read: () => backend.read(),
  update: (fn) => backend.update(fn),
  // Convenience for code that works on one tournament: fn receives that tournament's data.
  updateTournament: (key, fn) => backend.update((doc) => {
    const tournament = findTournament(doc, key);
    if (!tournament) throw new StoreError('That tournament no longer exists.', 'NO_TOURNAMENT');
    return fn(doc.tournaments[key], tournament, doc);
  }),
  findTournament,
  close: () => backend.close(),
  findFixture,
};
