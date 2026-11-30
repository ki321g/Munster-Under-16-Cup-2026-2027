'use strict';

function hasScore(f) {
  return f.homeScore !== null && f.homeScore !== undefined && f.awayScore !== null && f.awayScore !== undefined;
}

function isResult(f) {
  return hasScore(f) || !!f.inResults;
}

function byDateAsc(a, b) {
  return `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`) || a.home.localeCompare(b.home);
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

module.exports = { hasScore, isResult, byDateAsc, formatDate, formatDateTime, groupByDate };
