'use strict';

// Knockout stage: quarter-finals, semi-finals, final.
//
// Each side of a match has a "source" saying where its team comes from:
//   "g1:2"   -> team in 2nd place of group g1 (filled in once every game in that group has a result)
//   "W:qf1"  -> winner of match qf1 (filled in once that match has a result)
//   "team"   -> fixed team name typed by the admin (homeTeam / awayTeam)
//   ""       -> to be confirmed
// Until a source can be resolved the page shows a placeholder such as "1st Group 1" or "Winner QF1".
// The automatic fetch never touches this section; it is managed entirely from the admin page.
// Every function takes the tournament (from competition.json) it works on.

function match(id, label, short, homeSource, awaySource) {
  return {
    id, label, short, homeSource, awaySource,
    homeTeam: '', awayTeam: '',
    homeScore: null, awayScore: null,
    winner: '', // '' = decide from the score, or 'home' / 'away' (e.g. a draw settled by a tiebreak)
    date: '', time: '', venue: '', comment: '',
  };
}

/** Default bracket: 1st v 4th and 2nd v 3rd across the two groups; group winners can only meet in the final. */
function defaultKnockout(tournament) {
  const [a, b] = tournament.groups.map((g) => g.key);
  if (!b) {
    // Single group: top four go straight to semi-finals.
    return {
      rounds: [
        {
          key: 'sf',
          name: 'Semi-finals',
          matches: [
            match('sf1', 'Semi-final 1', 'SF1', `${a}:1`, `${a}:4`),
            match('sf2', 'Semi-final 2', 'SF2', `${a}:2`, `${a}:3`),
          ],
        },
        { key: 'f', name: 'Final', matches: [match('f1', 'Final', 'Final', 'W:sf1', 'W:sf2')] },
      ],
    };
  }
  return {
    rounds: [
      {
        key: 'qf',
        name: 'Quarter-finals',
        matches: [
          match('qf1', 'Quarter-final 1', 'QF1', `${a}:1`, `${b}:4`),
          match('qf2', 'Quarter-final 2', 'QF2', `${b}:2`, `${a}:3`),
          match('qf3', 'Quarter-final 3', 'QF3', `${b}:1`, `${a}:4`),
          match('qf4', 'Quarter-final 4', 'QF4', `${a}:2`, `${b}:3`),
        ],
      },
      {
        key: 'sf',
        name: 'Semi-finals',
        matches: [
          match('sf1', 'Semi-final 1', 'SF1', 'W:qf1', 'W:qf2'),
          match('sf2', 'Semi-final 2', 'SF2', 'W:qf3', 'W:qf4'),
        ],
      },
      {
        key: 'f',
        name: 'Final',
        matches: [match('f1', 'Final', 'Final', 'W:sf1', 'W:sf2')],
      },
    ],
  };
}

function ordinal(n) {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th';
  return `${n}${suffix}`;
}

function allMatches(knockout) {
  return knockout.rounds.flatMap((r) => r.matches);
}

function findMatch(knockout, id) {
  return allMatches(knockout).find((m) => m.id === id) || null;
}

function hasScore(m) {
  return m.homeScore !== null && m.homeScore !== undefined && m.awayScore !== null && m.awayScore !== undefined;
}

/** A group is complete when it has fixtures and every visible one has a result. */
function groupComplete(group, isResult) {
  const visible = group.fixtures.filter((f) => !f.hidden);
  return visible.length > 0 && group.standings.length > 0 && visible.every(isResult);
}

/**
 * Turn stored sources into display names.
 * Returns rounds whose matches carry home/away = { name, known } and winnerSide ('home' | 'away' | '').
 */
function resolveKnockout(tournament, data, isResult) {
  const knockout = data.knockout || defaultKnockout(tournament);
  const byId = new Map(allMatches(knockout).map((m) => [m.id, m]));
  const groupLabel = Object.fromEntries(tournament.groups.map((g) => [g.key, g.label]));
  const complete = Object.fromEntries(tournament.groups.map((g) => [g.key, groupComplete(data.groups[g.key], isResult)]));
  const TBC = { name: 'TBC', known: false };

  function winnerSide(m) {
    if (m.winner === 'home' || m.winner === 'away') return m.winner;
    if (hasScore(m) && m.homeScore !== m.awayScore) return m.homeScore > m.awayScore ? 'home' : 'away';
    return '';
  }

  function side(m, which, depth) {
    const source = m[`${which}Source`] || '';
    if (source === 'team') {
      return m[`${which}Team`] ? { name: m[`${which}Team`], known: true } : TBC;
    }
    if (source.startsWith('W:')) {
      const prev = byId.get(source.slice(2));
      if (!prev || depth > 8) return TBC;
      const pick = winnerSide(prev);
      const winner = pick ? side(prev, pick, depth + 1) : null;
      return winner && winner.known ? { name: winner.name, known: true } : { name: `Winner ${prev.short}`, known: false };
    }
    const [groupKey, posText] = source.split(':');
    const pos = Number(posText);
    if (!groupLabel[groupKey] || !pos) return TBC;
    const placeholder = `${ordinal(pos)} ${groupLabel[groupKey]}`;
    if (complete[groupKey]) {
      const row = [...data.groups[groupKey].standings].sort((x, y) => x.pos - y.pos)[pos - 1];
      if (row) return { name: row.team, known: true, seed: placeholder };
    }
    return { name: placeholder, known: false };
  }

  return knockout.rounds.map((round) => ({
    key: round.key,
    name: round.name,
    matches: round.matches.map((m) => ({
      ...m,
      home: side(m, 'home', 0),
      away: side(m, 'away', 0),
      winnerSide: winnerSide(m),
      hasScore: hasScore(m),
    })),
  }));
}

/** Choices for the admin "team comes from" dropdown of a given match. */
function sourceOptions(tournament, knockout, matchId) {
  const options = [{ value: '', label: 'To be confirmed' }];
  for (const g of tournament.groups) {
    for (let pos = 1; pos <= 8; pos++) options.push({ value: `${g.key}:${pos}`, label: `${ordinal(pos)} ${g.label}` });
  }
  // Only winners of earlier rounds, so a match can never depend on itself.
  const roundIndex = knockout.rounds.findIndex((r) => r.matches.some((m) => m.id === matchId));
  knockout.rounds.slice(0, Math.max(roundIndex, 0)).forEach((r) => {
    r.matches.forEach((m) => options.push({ value: `W:${m.id}`, label: `Winner ${m.short}` }));
  });
  options.push({ value: 'team', label: 'Fixed team (type the name)' });
  return options;
}

module.exports = { defaultKnockout, resolveKnockout, sourceOptions, findMatch };
