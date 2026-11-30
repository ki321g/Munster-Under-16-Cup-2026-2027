'use strict';

const crypto = require('crypto');
const express = require('express');
const config = require('../config');
const store = require('../store');
const h = require('../helpers');
const sec = require('../security');
const { runFetch } = require('../fetchJob');
const { clean } = require('../scraper');
const { defaultKnockout, resolveKnockout, sourceOptions, findMatch } = require('../knockout');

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

function notFound(res, what) {
  res.status(404).render('error', { title: 'Not found', message: `${what} not found.` });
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

router.get('/', async (req, res) => {
  const data = await store.read();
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
    knockout: resolveKnockout(data, h.isResult),
    showKnockout: data.settings.showKnockout,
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

function teamNames(data) {
  const names = new Set();
  for (const g of Object.values(data.groups)) {
    g.standings.forEach((r) => names.add(r.team));
    g.fixtures.forEach((f) => { names.add(f.home); names.add(f.away); });
  }
  return [...names].sort();
}

function renderFixtureForm(res, data, opts) {
  res.status(opts.errors && opts.errors.length ? 400 : 200).render('admin/fixture-form', {
    title: opts.fixture.id ? 'Edit fixture' : 'Add fixture',
    groups: config.groups,
    teams: teamNames(data),
    errors: [],
    ...opts,
  });
}

router.get('/fixtures/new', async (req, res) => {
  const groupKey = groupMeta(req.query.group) ? req.query.group : config.defaultGroup;
  renderFixtureForm(res, await store.read(), {
    fixture: { date: '', time: '', home: '', away: '', homeScore: null, awayScore: null, venue: '', comment: '' },
    groupKey,
  });
});

router.post('/fixtures', async (req, res) => {
  const groupKey = groupMeta(req.body.group) ? req.body.group : null;
  const { values, errors } = readFixtureForm(req.body);
  if (!groupKey) errors.push('Choose a group.');
  if (errors.length) {
    return renderFixtureForm(res, await store.read(), { fixture: values, groupKey: groupKey || config.defaultGroup, errors });
  }

  await store.update((data) => {
    data.groups[groupKey].fixtures.push({
      id: `m-${crypto.randomBytes(6).toString('hex')}`,
      ...values,
      scoreText: '',
      inResults: false,
      hidden: false,
      locked: true,
      manual: true,
      updatedAt: new Date().toISOString(),
    });
  });
  flash(req, 'ok', `Added ${values.home} v ${values.away}.`);
  res.redirect('/admin');
});

router.get('/fixtures/:id/edit', async (req, res) => {
  const data = await store.read();
  const found = store.findFixture(data, req.params.id);
  if (!found) return notFound(res, 'Fixture');
  renderFixtureForm(res, data, { fixture: found.fixture, groupKey: found.group.key });
});

router.post('/fixtures/:id', async (req, res) => {
  const { values, errors } = readFixtureForm(req.body);
  if (errors.length) {
    const data = await store.read();
    const found = store.findFixture(data, req.params.id);
    if (!found) return notFound(res, 'Fixture');
    return renderFixtureForm(res, data, { fixture: { ...values, id: found.fixture.id }, groupKey: found.group.key, errors });
  }

  const saved = await store.update((data) => {
    const found = store.findFixture(data, req.params.id);
    if (!found) return false;
    Object.assign(found.fixture, values, {
      scoreText: '',
      inResults: values.homeScore !== null,
      locked: true, // protect from the automatic fetch
      updatedAt: new Date().toISOString(),
    });
    return true;
  });
  if (!saved) return notFound(res, 'Fixture');
  flash(req, 'ok', `Saved and locked ${values.home} v ${values.away}.`);
  res.redirect('/admin');
});

function fixtureAction(name, apply, message) {
  router.post(`/fixtures/:id/${name}`, async (req, res) => {
    const outcome = await store.update((data) => {
      const found = store.findFixture(data, req.params.id);
      if (!found) return { status: 'missing' };
      const label = `${found.fixture.home} v ${found.fixture.away}`;
      if (apply(found.fixture, found.group) === false) return { status: 'denied' };
      return { status: 'ok', label };
    });
    if (outcome.status === 'missing') return notFound(res, 'Fixture');
    if (outcome.status === 'denied') flash(req, 'error', 'That action is not available for this fixture.');
    else flash(req, 'ok', `${message}: ${outcome.label}.`);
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
  req.groupMeta = groupMeta(key);
  if (!req.groupMeta) return notFound(res, 'Group');
  next();
});

function renderStandingsForm(res, meta, opts) {
  res.status(opts.errors.length ? 400 : 200).render('admin/standings-form', {
    title: `Edit standings - ${meta.label}`,
    meta,
    ...opts,
  });
}

router.get('/standings/:group', async (req, res) => {
  const group = (await store.read()).groups[req.groupMeta.key];
  renderStandingsForm(res, req.groupMeta, {
    locked: group.standingsLocked,
    rows: [...group.standings].sort((a, b) => a.pos - b.pos),
    errors: [],
  });
});

router.post('/standings/:group', async (req, res) => {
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
    const group = (await store.read()).groups[req.groupMeta.key];
    return renderStandingsForm(res, req.groupMeta, { locked: group.standingsLocked, rows, errors });
  }

  await store.update((data) => {
    const group = data.groups[req.groupMeta.key];
    group.standings = rows.sort((a, b) => a.pos - b.pos);
    group.standingsLocked = true;
  });
  flash(req, 'ok', `${req.groupMeta.label} standings saved and locked.`);
  res.redirect('/admin');
});

router.post('/standings/:group/unlock', async (req, res) => {
  await store.update((data) => {
    data.groups[req.groupMeta.key].standingsLocked = false;
  });
  flash(req, 'ok', `${req.groupMeta.label} standings unlocked (next fetch will overwrite).`);
  res.redirect('/admin');
});

// ---------- knockout stage ----------

function readKnockoutForm(body, options) {
  const errors = [];
  const allowed = new Set(options.map((o) => o.value));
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
  const source = (v, label) => {
    const s = clean(v);
    if (!allowed.has(s)) {
      errors.push(`${label}: choose where the team comes from.`);
      return '';
    }
    return s;
  };

  const values = {
    homeSource: source(body.homeSource, 'Home team'),
    awaySource: source(body.awaySource, 'Away team'),
    homeTeam: text(body.homeTeam, 80),
    awayTeam: text(body.awayTeam, 80),
    homeScore: score(body.homeScore, 'Home'),
    awayScore: score(body.awayScore, 'Away'),
    winner: ['home', 'away'].includes(body.winner) ? body.winner : '',
    date: clean(body.date),
    time: clean(body.time),
    venue: text(body.venue, 120),
    comment: text(body.comment, 200),
  };

  if (values.date && (!/^\d{4}-\d{2}-\d{2}$/.test(values.date) || isNaN(new Date(`${values.date}T00:00:00Z`)))) errors.push('Date is not valid.');
  if (values.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(values.time)) errors.push('Time must be HH:MM.');
  if ((values.homeScore === null) !== (values.awayScore === null)) errors.push('Enter both scores or neither.');
  if (values.homeSource === 'team' && !values.homeTeam) errors.push('Home team: type the fixed team name.');
  if (values.awaySource === 'team' && !values.awayTeam) errors.push('Away team: type the fixed team name.');
  return { values, errors };
}

function renderKnockoutForm(res, data, match, errors) {
  res.status(errors.length ? 400 : 200).render('admin/knockout-form', {
    title: `Edit ${match.label}`,
    match,
    options: sourceOptions(data.knockout, match.id),
    teams: teamNames(data),
    errors,
  });
}

router.post('/settings/knockout', async (req, res) => {
  const show = req.body.show === 'on';
  await store.update((data) => {
    data.settings.showKnockout = show;
  });
  flash(req, 'ok', show ? 'Knockout section is now shown on the public page.' : 'Knockout section is now hidden from the public page.');
  res.redirect('/admin');
});

router.post('/knockout/reset', async (req, res) => {
  await store.update((data) => {
    data.knockout = defaultKnockout();
  });
  flash(req, 'ok', 'Knockout bracket reset to the default pairings.');
  res.redirect('/admin');
});

router.get('/knockout/:mid/edit', async (req, res) => {
  const data = await store.read();
  const match = findMatch(data.knockout, req.params.mid);
  if (!match) return notFound(res, 'Knockout match');
  renderKnockoutForm(res, data, match, []);
});

router.post('/knockout/:mid', async (req, res) => {
  const data = await store.read();
  const match = findMatch(data.knockout, req.params.mid);
  if (!match) return notFound(res, 'Knockout match');

  const { values, errors } = readKnockoutForm(req.body, sourceOptions(data.knockout, match.id));
  if (errors.length) return renderKnockoutForm(res, data, { ...match, ...values }, errors);

  const saved = await store.update((fresh) => {
    const target = findMatch(fresh.knockout, req.params.mid);
    if (!target) return false;
    Object.assign(target, values);
    return true;
  });
  if (!saved) return notFound(res, 'Knockout match');
  flash(req, 'ok', `Saved ${match.label}.`);
  res.redirect('/admin');
});

module.exports = router;
