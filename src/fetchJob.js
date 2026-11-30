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

const running = new Map();

/**
 * Fetch and merge the given tournaments (all of them when no keys are passed).
 * Concurrent calls for the same set in this process share one run.
 */
function runFetch(reason = 'manual', keys) {
  const jobKey = keys && keys.length ? [...keys].sort().join(',') : '*';
  if (running.has(jobKey)) return running.get(jobKey);

  const job = (async () => {
    const catalog = (await store.read()).catalog;
    const wanted = catalog.tournaments.filter((t) => jobKey === '*' || keys.includes(t.key));

    // Scrape first, all groups at once (slow, network), then merge inside one short locked update.
    const scrapes = await Promise.all(
      wanted.flatMap((t) => t.groups.map((g) => fetchLeaguePage(g.url, g.key).then(
        (scraped) => ({ t, g, scraped }),
        (err) => ({ t, g, error: err.message }),
      ))),
    );

    const multi = catalog.tournaments.length > 1;
    let summary = [];
    let errors = [];

    await store.update((doc) => {
      summary = []; // reset: this function re-runs if the save has to be retried
      errors = [];
      const now = new Date().toISOString();
      for (const t of wanted) {
        const data = doc.tournaments[t.key];
        if (!data || !store.findTournament(doc, t.key)) continue; // removed while we were fetching
        const failed = [];
        let succeeded = 0;
        for (const r of scrapes) {
          if (r.t !== t) continue;
          const name = multi ? `${t.label} ${r.g.label}` : r.g.label;
          if (r.error) {
            failed.push(`${name}: ${r.error}`);
            continue;
          }
          const group = data.groups[r.g.key];
          if (!group) continue; // group removed while we were fetching
          const updated = mergeGroup(group, r.scraped);
          summary.push(`${name}: ${r.scraped.fixtures.length} fixtures (${updated} updated), ${r.scraped.standings.length} standings rows`);
          succeeded++;
        }
        data.lastFetchAttemptAt = now;
        data.lastFetchError = failed.length ? failed.join('; ') : null;
        if (succeeded) data.lastFetchAt = now;
        errors.push(...failed);
      }
    });

    console.log(`[fetch:${reason}] ${summary.join(' | ') || 'nothing fetched'}${errors.length ? ' | ERRORS: ' + errors.join('; ') : ''}`);
    return { ok: errors.length === 0, summary, errors };
  })().finally(() => {
    running.delete(jobKey);
  });

  running.set(jobKey, job);
  return job;
}

/** Keys of tournaments whose last successful fetch is missing or older than the stale limit. */
async function staleTournaments() {
  const doc = await store.read();
  const limit = config.staleAfterDays * 24 * 60 * 60 * 1000;
  return doc.catalog.tournaments
    .filter((t) => {
      const last = doc.tournaments[t.key].lastFetchAt;
      return !last || Date.now() - new Date(last).getTime() > limit;
    })
    .map((t) => t.key);
}

module.exports = { runFetch, staleTournaments, mergeGroup };
