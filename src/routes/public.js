'use strict';

const express = require('express');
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
  res.render('index', { title: 'Munster U16 Cup', groups, lastFetchAt: data.lastFetchAt });
});

router.get('/healthz', (req, res) => res.json({ ok: true }));

module.exports = router;
