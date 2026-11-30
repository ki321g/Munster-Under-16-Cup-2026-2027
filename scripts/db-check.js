'use strict';

// Usage: npm run db-check
// Connects to the configured storage, creates the table on first use, and prints a short summary.

const config = require('../src/config');
const store = require('../src/store');

(async () => {
  console.log(`Storage: ${store.name}`);
  if (!store.usesDatabase) {
    console.log('DATABASE_URL is not set, so the JSON file is being used.');
  }
  try {
    const data = await store.read();
    for (const g of config.groups) {
      const group = data.groups[g.key];
      console.log(`${g.label}: ${group.fixtures.length} fixtures, ${group.standings.length} standings rows`);
    }
    console.log(`Last fetch: ${data.lastFetchAt || 'never'}`);
    console.log('OK');
  } catch (err) {
    console.error(`FAILED: ${err.code ? err.code + ' ' : ''}${err.message}`);
    if (['ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT'].includes(err.code)) {
      console.error('Could not reach the database host. Supabase "direct connection" hosts (db.<ref>.supabase.co) are IPv6-only;');
      console.error('on an IPv4-only network use the "Session pooler" or "Transaction pooler" connection string from the Supabase dashboard instead.');
    }
    process.exitCode = 1;
  } finally {
    await store.close().catch(() => {});
  }
})();
