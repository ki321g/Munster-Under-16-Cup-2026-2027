'use strict';

// Storage with two interchangeable backends behind one async API:
//   - Postgres (Supabase) when DATABASE_URL is set: the whole dataset is one JSONB row.
//   - JSON file in DATA_DIR otherwise (handy for local development).
//
//   read()      -> fresh copy of the data
//   update(fn)  -> runs fn(data) under a lock, saves, returns fn's result
//
// Nothing is cached between calls, so this is safe when several server instances share the database.

const fs = require('fs');
const path = require('path');
const config = require('./config');

function emptyData() {
  const groups = {};
  for (const g of config.groups) {
    groups[g.key] = { key: g.key, name: '', fixtures: [], standings: [], standingsLocked: false };
  }
  return { version: 1, lastFetchAt: null, lastFetchAttemptAt: null, lastFetchError: null, groups };
}

function normalise(stored) {
  const data = emptyData();
  if (!stored || typeof stored !== 'object') return data;
  return { ...data, ...stored, groups: { ...data.groups, ...(stored.groups || {}) } };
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

// ---------- Postgres (Supabase) backend ----------

const TABLE = 'u16cup_state';

function sslOptions(url) {
  const host = new URL(url).hostname;
  if (['localhost', '127.0.0.1', '::1'].includes(host) || process.env.DATABASE_SSL === 'false') return false;
  // Supply the provider's CA certificate (PEM) in DATABASE_CA_CERT to verify the server certificate.
  if (process.env.DATABASE_CA_CERT) return { ca: process.env.DATABASE_CA_CERT, rejectUnauthorized: true };
  return { rejectUnauthorized: false }; // encrypted, but the certificate is not verified
}

function postgresBackend(url) {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: url,
    ssl: sslOptions(url),
    max: 3,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
  });
  pool.on('error', (err) => console.error('[store] database connection error:', err.message));

  let ready = null;
  const init = () => {
    if (!ready) {
      ready = (async () => {
        await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
          id integer PRIMARY KEY CHECK (id = 1),
          data jsonb NOT NULL,
          updated_at timestamptz NOT NULL DEFAULT now()
        )`);
        // Supabase exposes tables in "public" through its REST API. Row level security with no
        // policies blocks that route; this app connects as the table owner and is unaffected.
        await pool.query(`ALTER TABLE ${TABLE} ENABLE ROW LEVEL SECURITY`);
        // First run: seed from a local data.json if there is one, so existing admin edits carry over.
        const seed = fs.existsSync(file) ? readFile() : emptyData();
        await pool.query(`INSERT INTO ${TABLE} (id, data) VALUES (1, $1::jsonb) ON CONFLICT (id) DO NOTHING`, [JSON.stringify(seed)]);
      })().catch((err) => {
        ready = null; // retry on the next call
        throw err;
      });
    }
    return ready;
  };

  return {
    name: `Postgres at ${new URL(url).host}`,
    async read() {
      await init();
      const { rows } = await pool.query(`SELECT data FROM ${TABLE} WHERE id = 1`);
      return normalise(rows[0] && rows[0].data);
    },
    async update(fn) {
      await init();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Row lock: concurrent updates (admin edit vs. fetch, or two instances) queue instead of overwriting each other.
        const { rows } = await client.query(`SELECT data FROM ${TABLE} WHERE id = 1 FOR UPDATE`);
        const data = normalise(rows[0] && rows[0].data);
        const result = await fn(data);
        await client.query(`UPDATE ${TABLE} SET data = $1::jsonb, updated_at = now() WHERE id = 1`, [JSON.stringify(data)]);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close() {
      return pool.end();
    },
  };
}

const backend = config.databaseUrl ? postgresBackend(config.databaseUrl) : fileBackend();

module.exports = {
  name: backend.name,
  usesDatabase: Boolean(config.databaseUrl),
  read: () => backend.read(),
  update: (fn) => backend.update(fn),
  close: () => backend.close(),
  findFixture,
};
