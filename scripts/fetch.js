'use strict';

// Test the scraper:  npm run fetch            (dry run - prints what was parsed for every tournament)
//                    npm run fetch -- --save  (also merges into the data store)

const config = require('../src/config');
const { fetchLeaguePage } = require('../src/scraper');

async function dryRun() {
  let failed = false;
  for (const t of config.tournaments) {
    console.log(`\n##### ${t.title} (${t.key})`);
    for (const g of t.groups) {
      console.log(`\n=== ${g.label}  ${g.url}`);
      try {
        const { name, fixtures, standings } = await fetchLeaguePage(g.url, g.key);
        const results = fixtures.filter((f) => f.homeScore !== null || f.inResults);
        console.log(`Name: ${name}`);
        console.log(`Fixtures: ${fixtures.length} (${results.length} with results)`);
        console.table(fixtures.map((f) => ({
          date: f.date,
          time: f.time,
          home: f.home,
          score: f.homeScore !== null ? `${f.homeScore}-${f.awayScore}` : f.scoreText,
          away: f.away,
          venue: f.venue,
          comment: f.comment,
        })));
        console.log('Standings:');
        console.table(standings);
      } catch (err) {
        failed = true;
        console.error(`FAILED: ${err.message}`);
      }
    }
  }
  process.exitCode = failed ? 1 : 0;
}

async function save() {
  const { runFetch } = require('../src/fetchJob');
  const store = require('../src/store');
  try {
    const result = await runFetch('cli');
    console.log(`Saved to ${store.name}`);
    process.exitCode = result.ok ? 0 : 1;
  } finally {
    await store.close();
  }
}

(process.argv.includes('--save') ? save() : dryRun()).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
