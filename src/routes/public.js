'use strict';

const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const store = require('../store');
const h = require('../helpers');
const { runFetch } = require('../fetchJob');
const { resolveKnockout } = require('../knockout');

const router = express.Router();

/** Entries for the tournament menu in the header (empty when the site has one tournament). */
function tournamentNav(doc, activeKey) {
  const list = doc.catalog.tournaments;
  if (list.length < 2) return [];
  return list.map((t) => ({ label: t.label, title: t.title, href: `/${t.key}`, active: t.key === activeKey }));
}

function renderTournament(res, doc, t) {
  const data = doc.tournaments[t.key];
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
    tournamentNav: tournamentNav(doc, t.key),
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

// Browser tab icon, drawn from the site badge in competition.json.
const XML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
router.get('/favicon.svg', (req, res) => {
  const badge = config.site.badge.replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);
  const size = [0, 40, 30, 24, 19][config.site.badge.length] || 19;
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('image/svg+xml').send(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
    + '<rect width="64" height="64" rx="14" fill="#c8102e"/>'
    + `<text x="32" y="33" font-family="Segoe UI,Arial,Helvetica,sans-serif" font-size="${size}" font-weight="800" fill="#fff" text-anchor="middle" dominant-baseline="central">${badge}</text>`
    + '</svg>',
  );
});

// Home: with one tournament show it directly; with several show a list to choose from.
router.get('/', async (req, res) => {
  const doc = await store.read();
  const list = doc.catalog.tournaments;
  if (list.length === 1) return renderTournament(res, doc, list[0]);
  const cards = list.map((t) => {
    const data = doc.tournaments[t.key];
    const fixtures = t.groups.flatMap((g) => data.groups[g.key].fixtures.filter((f) => !f.hidden));
    const teams = t.groups.reduce((n, g) => n + data.groups[g.key].standings.length, 0);
    // Undated (to be confirmed) fixtures sort last, so this is the next dated game if there is one.
    const toPlay = fixtures.filter((f) => !h.isResult(f)).sort(h.byDateAsc);
    const next = toPlay[0];
    return {
      key: t.key,
      title: t.title,
      label: t.label,
      groups: t.groups.length,
      teams,
      played: fixtures.filter(h.isResult).length,
      total: fixtures.length,
      nextDate: next ? next.date : '',
      toPlay: toPlay.length,
    };
  });
  res.render('home', { title: config.site.title, tournamentNav: tournamentNav(doc, ''), cards });
});

// One tournament: /u16, /u14 ...
router.get('/:tkey', async (req, res, next) => {
  const doc = await store.read();
  const t = store.findTournament(doc, req.params.tkey);
  if (!t) return next(); // not a tournament: falls through to the 404 page
  renderTournament(res, doc, t);
});

module.exports = router;
