'use strict';

// Usage: npm run db-check
// Connects to the configured storage and prints a short summary per tournament.

const config = require('../src/config');
const store = require('../src/store');

(async () => {
  console.log(`Storage: ${store.name}`);
  if (!store.usesDatabase) {
    console.log('SUPABASE_URL is not set, so the local JSON file is being used.');
  }
  try {
    const doc = await store.read();
    for (const t of config.tournaments) {
      const data = doc.tournaments[t.key];
      console.log(`${t.title} (${t.key}) - last fetch: ${data.lastFetchAt || 'never'}`);
      for (const g of t.groups) {
        const group = data.groups[g.key];
        console.log(`  ${g.label}: ${group.fixtures.length} fixtures, ${group.standings.length} standings rows`);
      }
    }
    const extra = Object.keys(doc.tournaments).filter((k) => !config.tournamentByKey[k]);
    if (extra.length) console.log(`Stored but not in competition.json (kept, not shown): ${extra.join(', ')}`);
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
