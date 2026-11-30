'use strict';

const crypto = require('crypto');
const express = require('express');
const { runFetch } = require('../fetchJob');
const { resolveKnockout } = require('../knockout');
const config = require('../config');
const store = require('../store');
const h = require('../helpers');

const router = express.Router();

router.get('/', async (req, res) => {
  const data = await store.read();
  const groups = config.groups.map((g) => {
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
    title: config.site.title,
    groups,
    knockout: data.settings.showKnockout ? resolveKnockout(data, h.isResult) : null,
    lastFetchAt: data.lastFetchAt,
  });
});

router.get('/healthz', (req, res) => res.json({ ok: true }));

// Scheduled fetch for hosts with no always-on process (where node-cron cannot fire).
// An external scheduler calls this URL with "Authorization: Bearer <CRON_SECRET>".
// Disabled (404) unless CRON_SECRET is set.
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

module.exports = router;
