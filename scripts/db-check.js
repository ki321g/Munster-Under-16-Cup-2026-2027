'use strict';

// Usage: npm run db-check
// Connects to the configured storage and prints a short summary.

const config = require('../src/config');
const store = require('../src/store');

(async () => {
  console.log(`Storage: ${store.name}`);
  if (!store.usesDatabase) {
    console.log('SUPABASE_URL is not set, so the local JSON file is being used.');
  }
  try {
    const data = await store.read();
    for (const g of config.groups) {
      const group = data.groups[g.key];
      console.log(`${g.label}: ${group.fixtures.length} fixtures, ${group.standings.length} standings rows`);
    }
    console.log(`Last fetch: ${data.lastFetchAt || 'never'}`);
    if (store.usesDatabase) {
      await store.update(() => {}); // prove that writes work too
      console.log('Write test: OK');
    }
    console.log('OK');
  } catch (err) {
    console.error(`FAILED: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await store.close().catch(() => {});
  }
})();
