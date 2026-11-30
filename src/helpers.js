'use strict';

function hasScore(f) {
  return f.homeScore !== null && f.homeScore !== undefined && f.awayScore !== null && f.awayScore !== undefined;
}

function isResult(f) {
  return hasScore(f) || !!f.inResults;
}

/** Oldest first; fixtures with no date yet (to be confirmed) go last. */
function byDateAsc(a, b) {
  const key = (f) => `${f.date || '9999-99-99'} ${f.time || ''}`;
  return key(a).localeCompare(key(b)) || a.home.localeCompare(b.home);
}

/** Heading for a block of fixtures sharing a date. */
function dayLabel(iso) {
  return iso ? formatDate(iso) : 'Date to be confirmed';
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00Z`);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString('en-IE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function formatDateTime(iso) {
  if (!iso) return 'never';
  return new Date(iso).toLocaleString('en-IE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Dublin' });
}

/** Group a sorted fixture list into [{ date, fixtures }] blocks. */
function groupByDate(fixtures) {
  const blocks = [];
  for (const f of fixtures) {
    const last = blocks[blocks.length - 1];
    if (last && last.date === f.date) last.fixtures.push(f);
    else blocks.push({ date: f.date, fixtures: [f] });
  }
  return blocks;
}

module.exports = { hasScore, isResult, byDateAsc, dayLabel, formatDate, formatDateTime, groupByDate };
