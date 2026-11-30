'use strict';

const crypto = require('crypto');
const cheerio = require('cheerio');

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function clean(s) {
  return String(s == null ? '' : s).replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/** Parse "05 Dec 2026", "Sat 5 December 2026", "05/12/2026" or "2026-12-05" to "YYYY-MM-DD". */
function parseDate(text) {
  const s = clean(text);
  let m = s.match(/(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})/);
  if (m) {
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (month) return `${m[3]}-${pad(month)}-${pad(m[1])}`;
  }
  m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/(\d{1,2})[/.](\d{1,2})[/.](\d{4})/);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return null;
}

function parseTime(text) {
  const m = clean(text).match(/(\d{1,2})[:.](\d{2})/);
  return m ? `${pad(m[1])}:${m[2]}` : '';
}

/** Leading whole number of a value such as "36", "36 (6 3 )" or "36(6T)". */
function toScore(v) {
  const m = clean(v).match(/^(\d{1,3})(?!\d)/);
  return m ? Number(m[1]) : null;
}

/** Tries from "36(6T)". Null when not stated. */
function toTries(v) {
  const m = clean(v).match(/\(\s*(\d{1,2})\s*T\s*\)/i);
  return m ? Number(m[1]) : null;
}

/**
 * Scores as published on SportLoMo look like "36(6T) V 7(1T)" (points, tries), with
 * data-homescore="36 (6 3 )" on the row. Sources are tried in this order:
 * 1. data-homescore / data-awayscore attributes (leading number)
 * 2. the two score spans in the cell
 * 3. free text: "12 - 7", "12:7", "12 v 7", with or without bracketed extras
 * 4. any text containing exactly two numbers
 * Anything else (e.g. "P - P") is kept verbatim in scoreText.
 */
function parseScore(text, homeAttr, awayAttr, homeSpan, awaySpan) {
  const scoreText = clean(text);
  let home = toScore(homeAttr);
  let away = toScore(awayAttr);
  if (home === null || away === null) {
    home = toScore(homeSpan);
    away = toScore(awaySpan);
  }
  if (home === null || away === null) {
    home = away = null;
    const m = scoreText.match(/(\d{1,3})\s*(?:\([^)]*\))?\s*(?:-|–|—|:|vs?\.?)\s*(\d{1,3})/i);
    if (m) {
      home = Number(m[1]);
      away = Number(m[2]);
    } else {
      const nums = scoreText.match(/\d{1,3}/g);
      if (nums && nums.length === 2) {
        home = Number(nums[0]);
        away = Number(nums[1]);
      }
    }
  }
  return {
    homeScore: home,
    awayScore: away,
    homeTries: home === null ? null : toTries(homeSpan),
    awayTries: away === null ? null : toTries(awaySpan),
    scoreText: home === null ? scoreText : '',
  };
}

function parseFixtures($, groupKey) {
  const scope = $('#fixContents').length ? $('#fixContents') : $.root();
  const byId = new Map();

  scope.find('ul').each((_, el) => {
    const $ul = $(el);
    if ($ul.hasClass('table-header')) return;
    const $lis = $ul.children('li');
    if ($lis.length < 5) return;

    const cell = (cls, idx) => {
      const $byClass = $lis.filter('.' + cls).first();
      return clean(($byClass.length ? $byClass : $lis.eq(idx)).text());
    };

    // Fixtures not yet scheduled are listed with the date "TBC": they are kept, with an empty date.
    // A row with no date counts as a fixture only when it carries a fixture id (rules out headers, menus).
    const fid = clean($ul.find('[data-fid]').first().attr('data-fid'));
    const date = parseDate($ul.attr('data-date')) || parseDate(cell('date', 0)) || '';
    if (!date && !fid) return;

    const home = clean($ul.attr('data-hometeam')) || cell('team1', 2);
    const away = clean($ul.attr('data-awayteam')) || cell('team2', 4);
    if (!home || !away) return;

    // Venue lives in a non-<li> element inside the same <ul>.
    let venue = clean($ul.attr('data-venue'));
    if (!venue) {
      $ul.children().not('li').find('*').addBack().each((__, node) => {
        const m = clean($(node).text()).match(/^Venue\s*:\s*(.+)$/i);
        if (m && !venue) venue = m[1];
      });
    }

    const sourceId = fid || crypto.createHash('sha1').update(`${date}|${home}|${away}`).digest('hex').slice(0, 10);
    const inResults = $ul.closest('#results_league').length > 0;

    const fixture = {
      id: `${groupKey}-${sourceId}`,
      date,
      // Unscheduled fixtures show a placeholder time of 00:00: not a real kick-off.
      time: date ? parseTime($ul.attr('data-time')) || parseTime(cell('time', 1)) : '',
      home,
      away,
      ...parseScore(
        cell('tscore', 3),
        $ul.attr('data-homescore'),
        $ul.attr('data-awayscore'),
        $ul.find('.score-value.fir').first().text(),
        $ul.find('.score-value.sec').first().text(),
      ),
      venue,
      comment: clean($ul.attr('data-comment')) || cell('comment', 5),
      inResults,
    };

    // Same fixture may appear in both tabs: prefer the results copy.
    if (!byId.has(fixture.id) || inResults) byId.set(fixture.id, fixture);
  });

  return [...byId.values()];
}

function parseStandings($) {
  let $table = null;
  $('table').each((_, el) => {
    const head = clean($(el).find('thead').text());
    if (!$table && /Team/i.test(head) && /Pts/i.test(head)) $table = $(el);
  });
  if (!$table) return [];

  const headers = $table.find('thead tr').last().find('th').map((_, th) => clean($(th).text()).toLowerCase()).get();
  const rows = [];

  $table.find('tbody tr').each((i, tr) => {
    const $tds = $(tr).children('td');
    const byTitle = {};
    const untitled = [];
    $tds.each((j, td) => {
      const title = clean($(td).attr('data-title')).toLowerCase() || headers[j] || '';
      const value = clean($(td).text());
      if (title) byTitle[title] = value;
      else untitled.push(value);
    });
    const team = byTitle.team;
    if (!team) return;
    const num = (v) => (/^-?\d+$/.test(v || '') ? Number(v) : 0);
    // The real position is in an untitled first column; the "Pos" column is always 0.
    const pos = num(byTitle.pos) > 0 ? num(byTitle.pos) : num(untitled[0]) > 0 ? num(untitled[0]) : i + 1;
    rows.push({
      pos,
      team,
      played: num(byTitle.pld),
      won: num(byTitle.w),
      drawn: num(byTitle.d),
      lost: num(byTitle.l),
      points: num(byTitle.pts),
    });
  });

  return rows.sort((a, b) => a.pos - b.pos);
}

function parseLeaguePage(html, groupKey) {
  const $ = cheerio.load(html);
  return {
    name: clean($('#fixContents').prevAll().find('h1').first().text()) || clean($('h1').first().text()),
    fixtures: parseFixtures($, groupKey),
    standings: parseStandings($),
  };
}

async function fetchLeaguePage(url, groupKey) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; U16CupFixtures/1.0)', Accept: 'text/html' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  const parsed = parseLeaguePage(await res.text(), groupKey);
  if (!parsed.fixtures.length && !parsed.standings.length) {
    throw new Error(`No fixtures or standings found at ${url} (page layout changed?)`);
  }
  return parsed;
}

module.exports = { parseLeaguePage, fetchLeaguePage, parseDate, parseTime, parseScore, clean };
