'use strict';

// Admin area.
//   /admin/login, /admin/logout
//   /admin                     -> redirects to the default tournament
//   /admin/<tournament>/...    -> everything for one tournament (fixtures, standings, knockout, fetch)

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

router.get('/', (req, res) => res.redirect(`/admin/${config.defaultTournament}`));

// ---------- one tournament ----------

const t = express.Router({ mergeParams: true });

router.use('/:tkey', (req, res, next) => {
  const tournament = config.tournamentByKey[req.params.tkey];
  if (!tournament) return notFound(res, 'Tournament');
  req.t = tournament;
  req.base = `/admin/${tournament.key}`;
  res.locals.adminBase = req.base;
  res.locals.tournament = tournament;
  res.locals.tournamentNav = config.tournaments.length < 2 ? [] : config.tournaments.map((x) => ({
    label: x.label,
    href: `/admin/${x.key}`,
    active: x.key === tournament.key,
  }));
  next();
}, t);

const read = (req) => store.readTournament(req.t.key);
const update = (req, fn) => store.updateTournament(req.t.key, fn);

// ---------- dashboard ----------

t.get('/', async (req, res) => {
  const data = await read(req);
  const groups = req.t.groups.map((g) => ({
    ...g,
    name: data.groups[g.key].name,
    standingsLocked: data.groups[g.key].standingsLocked,
    standings: [...data.groups[g.key].standings].sort((a, b) => a.pos - b.pos),
    fixtures: [...data.groups[g.key].fixtures].sort(h.byDateAsc),
  }));
  res.render('admin/dashboard', {
    title: `Admin - ${req.t.title}`,
    defaultTab: req.t.defaultGroup,
    groups,
    knockout: resolveKnockout(req.t, data, h.isResult),
    showKnockout: data.settings.showKnockout,
    lastFetchAt: data.lastFetchAt,
    lastFetchAttemptAt: data.lastFetchAttemptAt,
    lastFetchError: data.lastFetchError,
  });
});

t.post('/fetch', async (req, res) => {
  try {
    const result = await runFetch('admin', [req.t.key]);
    if (result.ok) flash(req, 'ok', `Fetched. ${result.summary.join(' | ')}`);
    else flash(req, 'error', `Fetch problems: ${result.errors.join('; ')}${result.summary.length ? ' | ' + result.summary.join(' | ') : ''}`);
  } catch (err) {
    flash(req, 'error', `Fetch failed: ${err.message}`);
  }
  res.redirect(req.base);
});

// ---------- fixtures ----------

function groupMeta(req, key) {
  return req.t.groups.find((g) => g.key === key);
}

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

function renderFixtureForm(req, res, data, opts) {
  res.status(opts.errors && opts.errors.length ? 400 : 200).render('admin/fixture-form', {
    title: opts.fixture.id ? 'Edit fixture' : 'Add fixture',
    groups: req.t.groups,
    teams: teamNames(data),
    errors: [],
    ...opts,
  });
}

t.get('/fixtures/new', async (req, res) => {
  const groupKey = groupMeta(req, req.query.group) ? req.query.group : req.t.defaultGroup;
  renderFixtureForm(req, res, await read(req), {
    fixture: { date: '', time: '', home: '', away: '', homeScore: null, awayScore: null, venue: '', comment: '' },
    groupKey,
  });
});

t.post('/fixtures', async (req, res) => {
  const groupKey = groupMeta(req, req.body.group) ? req.body.group : null;
  const { values, errors } = readFixtureForm(req.body);
  if (!groupKey) errors.push('Choose a group.');
  if (errors.length) {
    return renderFixtureForm(req, res, await read(req), { fixture: values, groupKey: groupKey || req.t.defaultGroup, errors });
  }

  await update(req, (data) => {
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
  res.redirect(req.base);
});

t.get('/fixtures/:id/edit', async (req, res) => {
  const data = await read(req);
  const found = store.findFixture(data, req.params.id);
  if (!found) return notFound(res, 'Fixture');
  renderFixtureForm(req, res, data, { fixture: found.fixture, groupKey: found.group.key });
});

t.post('/fixtures/:id', async (req, res) => {
  const { values, errors } = readFixtureForm(req.body);
  if (errors.length) {
    const data = await read(req);
    const found = store.findFixture(data, req.params.id);
    if (!found) return notFound(res, 'Fixture');
    return renderFixtureForm(req, res, data, { fixture: { ...values, id: found.fixture.id }, groupKey: found.group.key, errors });
  }

  const saved = await update(req, (data) => {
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
  res.redirect(req.base);
});

function fixtureAction(name, apply, message) {
  t.post(`/fixtures/:id/${name}`, async (req, res) => {
    const outcome = await update(req, (data) => {
      const found = store.findFixture(data, req.params.id);
      if (!found) return { status: 'missing' };
      const label = `${found.fixture.home} v ${found.fixture.away}`;
      if (apply(found.fixture, found.group) === false) return { status: 'denied' };
      return { status: 'ok', label };
    });
    if (outcome.status === 'missing') return notFound(res, 'Fixture');
    if (outcome.status === 'denied') flash(req, 'error', 'That action is not available for this fixture.');
    else flash(req, 'ok', `${message}: ${outcome.label}.`);
    res.redirect(req.base);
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

function standingsGroup(req, res) {
  const meta = groupMeta(req, req.params.group);
  if (!meta) notFound(res, 'Group');
  return meta;
}

function renderStandingsForm(res, meta, opts) {
  res.status(opts.errors.length ? 400 : 200).render('admin/standings-form', {
    title: `Edit standings - ${meta.label}`,
    meta,
    ...opts,
  });
}

t.get('/standings/:group', async (req, res) => {
  const meta = standingsGroup(req, res);
  if (!meta) return;
  const group = (await read(req)).groups[meta.key];
  renderStandingsForm(res, meta, {
    locked: group.standingsLocked,
    rows: [...group.standings].sort((a, b) => a.pos - b.pos),
    errors: [],
  });
});

t.post('/standings/:group', async (req, res) => {
  const meta = standingsGroup(req, res);
  if (!meta) return;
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
    const group = (await read(req)).groups[meta.key];
    return renderStandingsForm(res, meta, { locked: group.standingsLocked, rows, errors });
  }

  await update(req, (data) => {
    const group = data.groups[meta.key];
    group.standings = rows.sort((a, b) => a.pos - b.pos);
    group.standingsLocked = true;
  });
  flash(req, 'ok', `${meta.label} standings saved and locked.`);
  res.redirect(req.base);
});

t.post('/standings/:group/unlock', async (req, res) => {
  const meta = standingsGroup(req, res);
  if (!meta) return;
  await update(req, (data) => {
    data.groups[meta.key].standingsLocked = false;
  });
  flash(req, 'ok', `${meta.label} standings unlocked (next fetch will overwrite).`);
  res.redirect(req.base);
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

function renderKnockoutForm(req, res, data, match, errors) {
  res.status(errors.length ? 400 : 200).render('admin/knockout-form', {
    title: `Edit ${match.label}`,
    match,
    options: sourceOptions(req.t, data.knockout, match.id),
    teams: teamNames(data),
    errors,
  });
}

t.post('/settings/knockout', async (req, res) => {
  const show = req.body.show === 'on';
  await update(req, (data) => {
    data.settings.showKnockout = show;
  });
  flash(req, 'ok', show ? 'Knockout section is now shown on the public page.' : 'Knockout section is now hidden from the public page.');
  res.redirect(req.base);
});

t.post('/knockout/reset', async (req, res) => {
  await update(req, (data) => {
    data.knockout = defaultKnockout(req.t);
  });
  flash(req, 'ok', 'Knockout bracket reset to the default pairings.');
  res.redirect(req.base);
});

t.get('/knockout/:mid/edit', async (req, res) => {
  const data = await read(req);
  const match = findMatch(data.knockout, req.params.mid);
  if (!match) return notFound(res, 'Knockout match');
  renderKnockoutForm(req, res, data, match, []);
});

t.post('/knockout/:mid', async (req, res) => {
  const data = await read(req);
  const match = findMatch(data.knockout, req.params.mid);
  if (!match) return notFound(res, 'Knockout match');

  const { values, errors } = readKnockoutForm(req.body, sourceOptions(req.t, data.knockout, match.id));
  if (errors.length) return renderKnockoutForm(req, res, data, { ...match, ...values }, errors);

  const saved = await update(req, (fresh) => {
    const target = findMatch(fresh.knockout, req.params.mid);
    if (!target) return false;
    Object.assign(target, values);
    return true;
  });
  if (!saved) return notFound(res, 'Knockout match');
  flash(req, 'ok', `Saved ${match.label}.`);
  res.redirect(req.base);
});

module.exports = router;
