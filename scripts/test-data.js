'use strict';

// Temporary test results, for checking the site end to end.
//
//   npm run test-data -- add [tournament]       made-up scores on the first 6 fixtures of each group,
//                                               with matching standings (all marked and locked)
//   npm run test-data -- add all [tournament]   same for EVERY group fixture, plus scores for the early
//                                               knockout rounds, so the bracket can be seen filling in
//   npm run test-data -- clear [tournament]     remove every test mark, unlock, and re-fetch real data
//   npm run test-data -- status [tournament]    show what is currently marked as test data
//
// [tournament] is a tournament's address key (e.g. u16). Left out, the default tournament is used.
// Test fixtures carry the comment "TEST DATA" so visitors are not misled, and are locked
// so the automatic fetch does not wipe them before you have finished looking.

const store = require('../src/store');
const h = require('../src/helpers');
const { runFetch } = require('../src/fetchJob');

const SCORES = [[24, 17], [12, 12], [31, 7], [10, 15], [22, 19], [5, 28]];
const LABEL = 'TEST DATA';
const scoreFor = (i) => SCORES[i] || [((i * 7 + 10) % 31) + 3, ((i * 11 + 5) % 29) + 3];
// Knockout test scores (only matches that exist in the bracket are used).
const KNOCKOUT = { qf1: [21, 14], qf2: [10, 17], qf3: [28, 25], qf4: [12, 12, 'away'], sf1: [19, 16] };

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

async function add(t, everything) {
  const summary = await store.updateTournament(t.key, (data) => {
    const lines = [];
    for (const g of t.groups) {
      const group = data.groups[g.key];
      const targets = [...group.fixtures]
        .filter((f) => !f.hidden && !f.manual && (!f.locked || f.testData))
        .sort(h.byDateAsc)
        .slice(0, everything ? undefined : SCORES.length);
      targets.forEach((f, i) => {
        if (!f.testData) f.testOriginalComment = f.comment || '';
        f.homeScore = scoreFor(i)[0];
        f.awayScore = scoreFor(i)[1];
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
    if (everything) {
      let n = 0;
      for (const round of data.knockout.rounds) {
        for (const m of round.matches) {
          const score = KNOCKOUT[m.id];
          if (!score) continue;
          if (!m.testData) m.testOriginal = { homeScore: m.homeScore, awayScore: m.awayScore, winner: m.winner, comment: m.comment };
          m.homeScore = score[0];
          m.awayScore = score[1];
          m.winner = score[2] || '';
          m.comment = LABEL;
          m.testData = true;
          n++;
        }
      }
      lines.push(`Knockout: ${n} matches given test scores`);
    }
    return lines;
  });
  summary.forEach((l) => console.log(l));
  console.log(`Saved to ${store.name}`);
}

async function clear(t) {
  const summary = await store.updateTournament(t.key, (data) => {
    const lines = [];
    for (const g of t.groups) {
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
    let k = 0;
    for (const round of data.knockout.rounds) {
      for (const m of round.matches) {
        if (!m.testData) continue;
        Object.assign(m, m.testOriginal || { homeScore: null, awayScore: null, winner: '', comment: '' });
        delete m.testData;
        delete m.testOriginal;
        k++;
      }
    }
    lines.push(`Knockout: ${k} test matches cleared`);
    return lines;
  });
  summary.forEach((l) => console.log(l));
  // Real fixtures and standings come back from the source.
  const result = await runFetch('test-clear', [t.key]);
  if (!result.ok) {
    console.error(`Re-fetch had problems: ${result.errors.join('; ')}`);
    process.exitCode = 1;
  }
}

async function status(t) {
  const data = (await store.read()).tournaments[t.key];
  for (const g of t.groups) {
    const group = data.groups[g.key];
    const test = group.fixtures.filter((f) => f.testData);
    console.log(`${g.label}: ${test.length} test fixtures, standings ${group.standingsTest ? 'TEST' : 'real'}`);
  }
  const ko = data.knockout.rounds.flatMap((r) => r.matches).filter((m) => m.testData);
  console.log(`Knockout: ${ko.length} test matches${ko.length ? ' (' + ko.map((m) => m.short).join(', ') + ')' : ''}`);
}

const actions = { add, clear, status };
const args = process.argv.slice(3);
const everything = args.includes('all');
const action = actions[process.argv[2]];

(async () => {
  const doc = await store.read();
  const key = args.find((a) => a !== 'all') || doc.catalog.defaultTournament;
  const tournament = store.findTournament(doc, key);
  if (!action || !tournament) {
    if (action) console.error(`Unknown tournament "${key}". Known: ${doc.catalog.tournaments.map((t) => t.key).join(', ')}`);
    console.error('Usage: npm run test-data -- add [all] [tournament] | clear [tournament] | status [tournament]');
    process.exitCode = 1;
    return;
  }
  console.log(`Tournament: ${tournament.title} (${tournament.key})`);
  await action(tournament, everything);
})()
  .catch((err) => {
    console.error(`FAILED: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => store.close());
