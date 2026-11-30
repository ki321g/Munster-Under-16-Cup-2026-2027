'use strict';

const config = require('./config');
const store = require('./store');
const { fetchLeaguePage } = require('./scraper');

/**
 * Merge freshly scraped data into a stored group.
 * - locked fixtures (admin-edited) are never overwritten
 * - manual fixtures (admin-added) are always kept
 * - the hidden flag survives updates
 * - standings are left alone while standingsLocked is set
 */
function mergeGroup(group, scraped) {
  const existing = new Map(group.fixtures.map((f) => [f.id, f]));
  const seen = new Set();
  const merged = [];
  let updated = 0;

  for (const s of scraped.fixtures) {
    seen.add(s.id);
    const cur = existing.get(s.id);
    if (cur && cur.locked) {
      merged.push(cur);
    } else {
      merged.push({ ...s, hidden: cur ? !!cur.hidden : false, locked: false, manual: false });
      updated++;
    }
  }
  for (const cur of group.fixtures) {
    if (seen.has(cur.id)) continue;
    // Drop source fixtures that disappeared, unless the scrape returned nothing at all.
    if (cur.manual || cur.locked || scraped.fixtures.length === 0) merged.push(cur);
  }

  group.fixtures = merged;
  if (scraped.name) group.name = scraped.name;
  if (!group.standingsLocked && scraped.standings.length) group.standings = scraped.standings;
  return updated;
}

let running = null;

/** Fetch both groups and merge. Concurrent calls share one run. */
function runFetch(reason = 'manual') {
  if (running) return running;
  running = (async () => {
    const data = store.load();
    const errors = [];
    const summary = [];

    for (const g of config.groups) {
      try {
        const scraped = await fetchLeaguePage(g.url, g.key);
        const updated = mergeGroup(data.groups[g.key], scraped);
        summary.push(`${g.label}: ${scraped.fixtures.length} fixtures (${updated} updated), ${scraped.standings.length} standings rows`);
      } catch (err) {
        errors.push(`${g.label}: ${err.message}`);
      }
    }

    const now = new Date().toISOString();
    data.lastFetchAttemptAt = now;
    data.lastFetchError = errors.length ? errors.join('; ') : null;
    if (errors.length < config.groups.length) data.lastFetchAt = now;
    store.save();

    console.log(`[fetch:${reason}] ${summary.join(' | ') || 'nothing fetched'}${errors.length ? ' | ERRORS: ' + errors.join('; ') : ''}`);
    return { ok: errors.length === 0, summary, errors };
  })().finally(() => {
    running = null;
  });
  return running;
}

function isStale() {
  const { lastFetchAt } = store.load();
  if (!lastFetchAt) return true;
  return Date.now() - new Date(lastFetchAt).getTime() > config.staleAfterDays * 24 * 60 * 60 * 1000;
}

module.exports = { runFetch, isStale, mergeGroup };
