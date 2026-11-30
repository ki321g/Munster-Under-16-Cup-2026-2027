'use strict';

const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const store = require('../store');
const h = require('../helpers');
const { runFetch } = require('../fetchJob');
const { resolveKnockout } = require('../knockout');

const router = express.Router();

/** Links for the tournament switcher in the header (empty when the site has one tournament). */
function tournamentNav(activeKey) {
  if (config.tournaments.length < 2) return [];
  return config.tournaments.map((t) => ({ label: t.label, href: `/${t.key}`, active: t.key === activeKey }));
}

function renderTournament(res, t, data) {
  const groups = t.groups.map((g) => {
    const group = data.groups[g.key];
    const visible = group.fixtures.filter((f) => !f.hidden).sort(h.byDateAsc);
    return {
      key: g.key,
      label: g.label,
      url: g.url,
      name: group.name,
      totalCount: visible.length,
      playedCount: visible.filter(h.isResult).length,
      standings: [...group.standings].sort((a, b) => a.pos - b.pos),
      results: h.groupByDate(visible.filter(h.isResult).reverse()),
      upcoming: h.groupByDate(visible.filter((f) => !h.isResult(f))),
    };
  });
  res.render('index', {
    title: t.title,
    tournament: t,
    tournamentNav: tournamentNav(t.key),
    defaultTab: t.defaultGroup,
    groups,
    knockout: data.settings.showKnockout ? resolveKnockout(t, data, h.isResult) : null,
    lastFetchAt: data.lastFetchAt,
  });
}

router.get('/healthz', (req, res) => res.json({ ok: true }));

// Scheduled fetch for hosts with no always-on process (where node-cron cannot fire).
// An external scheduler calls this URL with "Authorization: Bearer <CRON_SECRET>".
// Fetches every tournament. Disabled (404) unless CRON_SECRET is set.
router.get('/cron/fetch', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!config.cronSecret) return res.status(404).json({ ok: false, error: 'not enabled' });

  const sent = req.get('authorization') || '';
  const expected = `Bearer ${config.cronSecret}`;
  const a = crypto.createHash('sha256').update(sent).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ ok: false, error: 'unauthorized' });

  try {
    const result = await runFetch('scheduled');
    res.status(result.ok ? 200 : 502).json(result);
  } catch (err) {
    console.error('[fetch:scheduled]', err.message);
    res.status(500).json({ ok: false, error: 'fetch failed' });
  }
});

// Home: with one tournament show it directly; with several show a list to choose from.
router.get('/', async (req, res) => {
  const doc = await store.read();
  if (config.tournaments.length === 1) {
    const t = config.tournaments[0];
    return renderTournament(res, t, doc.tournaments[t.key]);
  }
  const cards = config.tournaments.map((t) => {
    const data = doc.tournaments[t.key];
    const fixtures = t.groups.flatMap((g) => data.groups[g.key].fixtures.filter((f) => !f.hidden));
    const teams = t.groups.reduce((n, g) => n + data.groups[g.key].standings.length, 0);
    const next = fixtures.filter((f) => !h.isResult(f)).sort(h.byDateAsc)[0];
    return {
      key: t.key,
      title: t.title,
      label: t.label,
      groups: t.groups.length,
      teams,
      played: fixtures.filter(h.isResult).length,
      total: fixtures.length,
      nextDate: next ? next.date : '',
    };
  });
  res.render('home', { title: config.site.title, tournamentNav: tournamentNav(''), cards });
});

// One tournament: /u16, /u14 ...
router.get('/:tkey', async (req, res, next) => {
  const t = config.tournamentByKey[req.params.tkey];
  if (!t) return next(); // not a tournament: falls through to the 404 page
  renderTournament(res, t, await store.readTournament(t.key));
});

module.exports = router;
