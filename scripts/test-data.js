'use strict';

// Temporary test results, for checking the site end to end.
//
//   npm run test-data -- add     put made-up scores on the first 6 fixtures of each group
//                                 and build matching standings (all marked and locked)
//   npm run test-data -- clear   remove every test mark, unlock, and re-fetch real data
//   npm run test-data -- status  show what is currently marked as test data
//
// Test fixtures carry the comment "TEST DATA" so visitors are not misled, and are locked
// so the automatic fetch does not wipe them before you have finished looking.

const config = require('../src/config');
const store = require('../src/store');
const h = require('../src/helpers');
const { runFetch } = require('../src/fetchJob');

const SCORES = [[24, 17], [12, 12], [31, 7], [10, 15], [22, 19], [5, 28]];
const LABEL = 'TEST DATA';

function buildStandings(group) {
  const table = new Map(group.standings.map((r) => [r.team, { team: r.team, played: 0, won: 0, drawn: 0, lost: 0, points: 0 }]));
  const row = (team) => {
    if (!table.has(team)) table.set(team, { team, played: 0, won: 0, drawn: 0, lost: 0, points: 0 });
    return table.get(team);
  };
  for (const f of group.fixtures) {
    if (!f.testData) continue;
    const home = row(f.home);
    const away = row(f.away);
    home.played++; away.played++;
    if (f.homeScore > f.awayScore) { home.won++; away.lost++; home.points += 4; }
    else if (f.homeScore < f.awayScore) { away.won++; home.lost++; away.points += 4; }
    else { home.drawn++; away.drawn++; home.points += 2; away.points += 2; }
  }
  return [...table.values()]
    .sort((a, b) => b.points - a.points || b.won - a.won || a.team.localeCompare(b.team))
    .map((r, i) => ({ pos: i + 1, ...r }));
}

async function add() {
  const summary = await store.update((data) => {
    const lines = [];
    for (const g of config.groups) {
      const group = data.groups[g.key];
      const targets = [...group.fixtures]
        .filter((f) => !f.hidden && !f.manual && (!f.locked || f.testData))
        .sort(h.byDateAsc)
        .slice(0, SCORES.length);
      targets.forEach((f, i) => {
        if (!f.testData) f.testOriginalComment = f.comment || '';
        f.homeScore = SCORES[i][0];
        f.awayScore = SCORES[i][1];
        f.scoreText = '';
        f.inResults = true;
        f.comment = LABEL;
        f.locked = true;
        f.testData = true;
      });
      if (targets.length) {
        group.standings = buildStandings(group);
        group.standingsLocked = true;
        group.standingsTest = true;
      }
      lines.push(`${g.label}: ${targets.length} fixtures given test scores, standings rebuilt`);
    }
    return lines;
  });
  summary.forEach((l) => console.log(l));
  console.log(`Saved to ${store.name}`);
}

async function clear() {
  const summary = await store.update((data) => {
    const lines = [];
    for (const g of config.groups) {
      const group = data.groups[g.key];
      let n = 0;
      for (const f of group.fixtures) {
        if (!f.testData) continue;
        f.homeScore = null;
        f.awayScore = null;
        f.inResults = false;
        f.comment = f.testOriginalComment || '';
        f.locked = false;
        delete f.testData;
        delete f.testOriginalComment;
        n++;
      }
      if (group.standingsTest) {
        group.standingsLocked = false;
        delete group.standingsTest;
      }
      lines.push(`${g.label}: ${n} test fixtures cleared and unlocked`);
    }
    return lines;
  });
  summary.forEach((l) => console.log(l));
  // Real fixtures and standings come back from the source.
  const result = await runFetch('test-clear');
  if (!result.ok) {
    console.error(`Re-fetch had problems: ${result.errors.join('; ')}`);
    process.exitCode = 1;
  }
}

async function status() {
  const data = await store.read();
  for (const g of config.groups) {
    const group = data.groups[g.key];
    const test = group.fixtures.filter((f) => f.testData);
    console.log(`${g.label}: ${test.length} test fixtures, standings ${group.standingsTest ? 'TEST' : 'real'}`);
    test.sort(h.byDateAsc).forEach((f) => console.log(`  ${f.date}  ${f.home} ${f.homeScore}-${f.awayScore} ${f.away}`));
  }
}

const actions = { add, clear, status };
const action = actions[process.argv[2]];
if (!action) {
  console.error('Usage: npm run test-data -- add | clear | status');
  process.exit(1);
}
action()
  .catch((err) => {
    console.error(`FAILED: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => store.close());
