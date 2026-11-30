'use strict';

const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const store = require('../store');
const h = require('../helpers');
const sec = require('../security');
const { runFetch } = require('../fetchJob');
const { clean } = require('../scraper');

const router = express.Router();

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  next();
});
router.use(sec.csrfToken);
router.use(sec.csrfVerify);

function flash(req, type, text) {
  req.session.flash = { type, text };
}

function groupMeta(key) {
  return config.groups.find((g) => g.key === key);
}

// ---------- login / logout ----------

router.get('/login', (req, res) => {
  if (req.session.admin) return res.redirect('/admin');
  res.render('admin/login', { title: 'Admin login', error: null, configured: sec.adminConfigured() });
});

router.post('/login', sec.loginLimiter, async (req, res) => {
  const ok = await sec.checkCredentials(req.body.username, req.body.password);
  if (!ok) {
    return res.status(401).render('admin/login', {
      title: 'Admin login',
      error: 'Wrong username or password.',
      configured: sec.adminConfigured(),
    });
  }
  sec.newSession(req, true);
  res.redirect('/admin');
});

router.post('/logout', (req, res) => {
  sec.newSession(req, false);
  res.redirect('/');
});

router.use(sec.requireAdmin);

// ---------- dashboard ----------

router.get('/', (req, res) => {
  const data = store.load();
  const groups = config.groups.map((g) => ({
    ...g,
    name: data.groups[g.key].name,
    standingsLocked: data.groups[g.key].standingsLocked,
    standings: [...data.groups[g.key].standings].sort((a, b) => a.pos - b.pos),
    fixtures: [...data.groups[g.key].fixtures].sort(h.byDateAsc),
  }));
  res.render('admin/dashboard', {
    title: 'Admin',
    groups,
    lastFetchAt: data.lastFetchAt,
    lastFetchAttemptAt: data.lastFetchAttemptAt,
    lastFetchError: data.lastFetchError,
  });
});

router.post('/fetch', async (req, res) => {
  try {
    const result = await runFetch('admin');
    if (result.ok) flash(req, 'ok', `Fetched. ${result.summary.join(' | ')}`);
    else flash(req, 'error', `Fetch problems: ${result.errors.join('; ')}${result.summary.length ? ' | ' + result.summary.join(' | ') : ''}`);
  } catch (err) {
    flash(req, 'error', `Fetch failed: ${err.message}`);
  }
  res.redirect('/admin');
});

// ---------- fixtures ----------

function readFixtureForm(body) {
  const errors = [];
  const text = (v, max) => clean(v).slice(0, max);
  const score = (v, label) => {
    const s = clean(v);
    if (s === '') return null;
    if (!/^\d{1,3}$/.test(s)) {
      errors.push(`${label} score must be a whole number.`);
      return null;
    }
    return Number(s);
  };

  const values = {
    date: clean(body.date),
    time: clean(body.time),
    home: text(body.home, 80),
    away: text(body.away, 80),
    homeScore: score(body.homeScore, 'Home'),
    awayScore: score(body.awayScore, 'Away'),
    venue: text(body.venue, 120),
    comment: text(body.comment, 200),
  };

  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.date) || isNaN(new Date(`${values.date}T00:00:00Z`))) errors.push('Date is required.');
  if (values.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(values.time)) errors.push('Time must be HH:MM.');
  if (!values.home || !values.away) errors.push('Both teams are required.');
  if ((values.homeScore === null) !== (values.awayScore === null)) errors.push('Enter both scores or neither.');
  return { values, errors };
}

function teamNames() {
  const data = store.load();
  const names = new Set();
  for (const g of Object.values(data.groups)) {
    g.standings.forEach((r) => names.add(r.team));
    g.fixtures.forEach((f) => { names.add(f.home); names.add(f.away); });
  }
  return [...names].sort();
}

function renderFixtureForm(res, opts) {
  res.status(opts.errors && opts.errors.length ? 400 : 200).render('admin/fixture-form', {
    title: opts.fixture.id ? 'Edit fixture' : 'Add fixture',
    groups: config.groups,
    teams: teamNames(),
    errors: [],
    ...opts,
  });
}

router.get('/fixtures/new', (req, res) => {
  const groupKey = groupMeta(req.query.group) ? req.query.group : config.groups[0].key;
  renderFixtureForm(res, { fixture: { date: '', time: '', home: '', away: '', homeScore: null, awayScore: null, venue: '', comment: '' }, groupKey });
});

router.post('/fixtures', (req, res) => {
  const groupKey = groupMeta(req.body.group) ? req.body.group : null;
  const { values, errors } = readFixtureForm(req.body);
  if (!groupKey) errors.push('Choose a group.');
  if (errors.length) return renderFixtureForm(res, { fixture: values, groupKey: groupKey || config.groups[0].key, errors });

  store.load().groups[groupKey].fixtures.push({
    id: `m-${crypto.randomBytes(6).toString('hex')}`,
    ...values,
    scoreText: '',
    inResults: false,
    hidden: false,
    locked: true,
    manual: true,
    updatedAt: new Date().toISOString(),
  });
  store.save();
  flash(req, 'ok', `Added ${values.home} v ${values.away}.`);
  res.redirect('/admin');
});

router.param('id', (req, res, next, id) => {
  const found = store.findFixture(id);
  if (!found) return res.status(404).render('error', { title: 'Not found', message: 'Fixture not found.' });
  req.found = found;
  next();
});

router.get('/fixtures/:id/edit', (req, res) => {
  renderFixtureForm(res, { fixture: req.found.fixture, groupKey: req.found.group.key });
});

router.post('/fixtures/:id', (req, res) => {
  const { fixture, group } = req.found;
  const { values, errors } = readFixtureForm(req.body);
  if (errors.length) return renderFixtureForm(res, { fixture: { ...values, id: fixture.id }, groupKey: group.key, errors });

  Object.assign(fixture, values, {
    scoreText: '',
    inResults: values.homeScore !== null,
    locked: true, // protect from the automatic fetch
    updatedAt: new Date().toISOString(),
  });
  store.save();
  flash(req, 'ok', `Saved and locked ${fixture.home} v ${fixture.away}.`);
  res.redirect('/admin');
});

function fixtureAction(name, apply, message) {
  router.post(`/fixtures/:id/${name}`, (req, res) => {
    const { fixture, group } = req.found;
    const result = apply(fixture, group);
    if (result === false) {
      flash(req, 'error', 'That action is not available for this fixture.');
    } else {
      store.save();
      flash(req, 'ok', `${message}: ${fixture.home} v ${fixture.away}.`);
    }
    res.redirect('/admin');
  });
}

fixtureAction('hide', (f) => { f.hidden = true; }, 'Hidden');
fixtureAction('restore', (f) => { f.hidden = false; }, 'Restored');
fixtureAction('unlock', (f) => (f.manual ? false : void (f.locked = false)), 'Unlocked (next fetch will overwrite)');
fixtureAction('delete', (f, g) => {
  if (!f.manual) return false; // source fixtures can only be hidden
  g.fixtures = g.fixtures.filter((x) => x.id !== f.id);
}, 'Deleted');

// ---------- standings ----------

router.param('group', (req, res, next, key) => {
  if (!groupMeta(key)) return res.status(404).render('error', { title: 'Not found', message: 'Group not found.' });
  req.group = store.load().groups[key];
  req.groupMeta = groupMeta(key);
  next();
});

router.get('/standings/:group', (req, res) => {
  res.render('admin/standings-form', {
    title: `Edit standings - ${req.groupMeta.label}`,
    meta: req.groupMeta,
    locked: req.group.standingsLocked,
    rows: [...req.group.standings].sort((a, b) => a.pos - b.pos),
    errors: [],
  });
});

router.post('/standings/:group', (req, res) => {
  const col = (name) => [].concat(req.body[name] || []);
  const teams = col('team');
  const errors = [];
  const rows = [];

  teams.slice(0, 40).forEach((rawTeam, i) => {
    const team = clean(rawTeam).slice(0, 80);
    if (!team) return; // blank team name removes the row
    const row = { team };
    for (const [field, label] of [['pos', 'Pos'], ['played', 'Pld'], ['won', 'W'], ['drawn', 'D'], ['lost', 'L'], ['points', 'Pts']]) {
      const raw = clean(col(field)[i]);
      if (raw === '' && field === 'pos') { row.pos = rows.length + 1; continue; }
      if (!/^-?\d{1,4}$/.test(raw)) { errors.push(`${team}: ${label} must be a whole number.`); row[field] = 0; continue; }
      row[field] = Number(raw);
    }
    rows.push(row);
  });

  if (errors.length) {
    return res.status(400).render('admin/standings-form', {
      title: `Edit standings - ${req.groupMeta.label}`, meta: req.groupMeta, locked: req.group.standingsLocked, rows, errors,
    });
  }

  req.group.standings = rows.sort((a, b) => a.pos - b.pos);
  req.group.standingsLocked = true;
  store.save();
  flash(req, 'ok', `${req.groupMeta.label} standings saved and locked.`);
  res.redirect('/admin');
});

router.post('/standings/:group/unlock', (req, res) => {
  req.group.standingsLocked = false;
  store.save();
  flash(req, 'ok', `${req.groupMeta.label} standings unlocked (next fetch will overwrite).`);
  res.redirect('/admin');
});

module.exports = router;
