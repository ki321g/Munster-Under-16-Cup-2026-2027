'use strict';

// Admin area.
//   /admin/login, /admin/logout
//   /admin                     -> redirects to the default tournament
//   /admin/tournaments         -> the list of tournaments on the site (add, edit, remove, default)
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
const { checkTournament, MAX_TOURNAMENTS } = require('../tournaments');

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

/** Tournament menu in the header (admin addresses). */
function setNav(req, res, activeKey) {
  res.locals.tournamentNav = req.doc.catalog.tournaments.map((x) => ({
    label: x.label,
    title: x.title,
    href: `/admin/${x.key}`,
    active: x.key === activeKey,
  }));
}

// Every admin page shows the tournament menu (req.doc was read once for this request in server.js).
router.use((req, res, next) => {
  setNav(req, res, '');
  next();
});

// ---------- site name ----------

router.post('/site', async (req, res) => {
  const title = clean(req.body.title).slice(0, 40);
  const tagline = clean(req.body.tagline).slice(0, 60);
  const badge = clean(req.body.badge).replace(/\s/g, '').slice(0, 4);
  if (!title) {
    flash(req, 'error', 'Site title is required.');
    return res.redirect('/admin/tournaments');
  }
  await store.update((doc) => {
    doc.site = { ...doc.site, title, tagline, badge: badge || title.slice(0, 2).toUpperCase() };
  });
  flash(req, 'ok', 'Site name saved. The browser tab icon can take up to an hour to follow a new badge.');
  res.redirect('/admin/tournaments');
});

router.get('/', (req, res) => res.redirect(`/admin/${req.doc.catalog.defaultTournament}`));

// ---------- tournament list (add, edit, remove, default) ----------

const allowHost = (host) => config.sourceHosts.some((h) => host === h || host.endsWith(`.${h}`));

function readTournamentForm(body, existing) {
  const col = (name) => [].concat(body[name] || []);
  const labels = col('glabel');
  const urls = col('gurl');
  const keys = col('gkey').map((k) => clean(k));
  const used = new Set(keys.filter(Boolean));
  let n = 0;
  const nextKey = () => {
    do { n++; } while (used.has(`g${n}`));
    used.add(`g${n}`);
    return `g${n}`;
  };

  const groups = [];
  urls.slice(0, 60).forEach((rawUrl, i) => {
    const url = clean(rawUrl);
    const label = clean(labels[i]);
    if (!url && !label) return; // blank row
    groups.push({ key: keys[i] || nextKey(), label: label || `Group ${groups.length + 1}`, url });
  });

  const wanted = clean(body.defaultGroup);
  const has = (key) => groups.some((g) => g.key === key);
  const defaultGroup = has(wanted) ? wanted : existing && has(existing.defaultGroup) ? existing.defaultGroup : '';

  return checkTournament({
    key: existing ? existing.key : clean(body.key).toLowerCase(),
    title: body.title,
    label: body.label,
    defaultGroup,
    showKnockout: existing ? existing.showKnockout : body.showKnockout === 'on',
    groups,
  }, { allowHost });
}

function renderTournamentForm(req, res, tournament, isNew, errors) {
  setNav(req, res, null);
  res.status(errors.length ? 400 : 200).render('admin/tournament-form', {
    title: isNew ? 'Add tournament' : `Edit ${tournament.title || 'tournament'}`,
    tournament,
    isNew,
    errors,
    sourceHosts: config.sourceHosts,
  });
}

router.get('/tournaments', (req, res) => {
  setNav(req, res, null);
  const { catalog, tournaments: stored } = req.doc;
  res.render('admin/tournaments', {
    title: 'Tournaments',
    defaultKey: catalog.defaultTournament,
    list: catalog.tournaments.map((x) => ({
      ...x,
      fixtures: x.groups.reduce((sum, g) => sum + stored[x.key].groups[g.key].fixtures.length, 0),
      lastFetchAt: stored[x.key].lastFetchAt,
    })),
    canAdd: catalog.tournaments.length < MAX_TOURNAMENTS,
  });
});

router.get('/tournaments/new', (req, res) => {
  renderTournamentForm(req, res, { key: '', title: '', label: '', defaultGroup: '', showKnockout: false, groups: [] }, true, []);
});

router.post('/tournaments', async (req, res) => {
  const { value, errors } = readTournamentForm(req.body, null);
  if (!errors.length && store.findTournament(req.doc, value.key)) errors.push(`Address key "${value.key}" is already used by another tournament.`);
  if (errors.length) return renderTournamentForm(req, res, value, true, errors);

  const outcome = await store.update((doc) => {
    if (store.findTournament(doc, value.key)) return 'exists';
    if (doc.catalog.tournaments.length >= MAX_TOURNAMENTS) return 'full';
    doc.catalog.tournaments.push(value);
    return 'ok';
  });
  if (outcome === 'exists') return renderTournamentForm(req, res, value, true, [`Address key "${value.key}" is already used by another tournament.`]);
  if (outcome === 'full') return renderTournamentForm(req, res, value, true, [`At most ${MAX_TOURNAMENTS} tournaments.`]);

  // Fill it straight away so the new pages are not empty.
  try {
    const result = await runFetch('admin', [value.key]);
    if (result.ok) flash(req, 'ok', `Added ${value.title}. ${result.summary.join(' | ')}`);
    else flash(req, 'error', `Added ${value.title}, but the first fetch had problems: ${result.errors.join('; ')}`);
  } catch (err) {
    flash(req, 'error', `Added ${value.title}, but the first fetch failed: ${err.message}`);
  }
  res.redirect(`/admin/${value.key}`);
});

router.get('/tournaments/:key/edit', (req, res) => {
  const tournament = store.findTournament(req.doc, req.params.key);
  if (!tournament) return notFound(res, 'Tournament');
  renderTournamentForm(req, res, tournament, false, []);
});

router.post('/tournaments/:key', async (req, res) => {
  const existing = store.findTournament(req.doc, req.params.key);
  if (!existing) return notFound(res, 'Tournament');
  const { value, errors } = readTournamentForm(req.body, existing);
  if (errors.length) return renderTournamentForm(req, res, value, false, errors);

  const saved = await store.update((doc) => {
    const index = doc.catalog.tournaments.findIndex((x) => x.key === value.key);
    if (index < 0) return false;
    doc.catalog.tournaments[index] = value;
    // Groups taken off the list lose their stored fixtures and standings.
    const data = doc.tournaments[value.key];
    const keep = new Set(value.groups.map((g) => g.key));
    for (const key of Object.keys((data && data.groups) || {})) {
      if (!keep.has(key)) delete data.groups[key];
    }
    return true;
  });
  if (!saved) return notFound(res, 'Tournament');
  flash(req, 'ok', `Saved ${value.title}. Use "Fetch results now" to load any new or changed groups.`);
  res.redirect(`/admin/${value.key}`);
});

router.post('/tournaments/:key/default', async (req, res) => {
  const found = await store.update((doc) => {
    const tournament = store.findTournament(doc, req.params.key);
    if (tournament) doc.catalog.defaultTournament = tournament.key;
    return tournament;
  });
  if (!found) return notFound(res, 'Tournament');
  flash(req, 'ok', `${found.title} is now the tournament the admin area opens first.`);
  res.redirect('/admin/tournaments');
});

router.post('/tournaments/:key/remove', async (req, res) => {
  const outcome = await store.update((doc) => {
    const tournament = store.findTournament(doc, req.params.key);
    if (!tournament) return { status: 'missing' };
    if (doc.catalog.tournaments.length === 1) return { status: 'last' };
    doc.catalog.tournaments = doc.catalog.tournaments.filter((x) => x.key !== tournament.key);
    if (doc.catalog.defaultTournament === tournament.key) doc.catalog.defaultTournament = doc.catalog.tournaments[0].key;
    return { status: 'ok', title: tournament.title, key: tournament.key };
  });
  if (outcome.status === 'missing') return notFound(res, 'Tournament');
  if (outcome.status === 'last') flash(req, 'error', 'The site needs at least one tournament. Add another before removing this one.');
  else flash(req, 'ok', `Removed ${outcome.title} from the site. Its fixtures and results are kept: add a tournament with the address key "${outcome.key}" to bring them back.`);
  res.redirect('/admin/tournaments');
});

// ---------- one tournament ----------

const t = express.Router({ mergeParams: true });

router.use('/:tkey', (req, res, next) => {
  const tournament = store.findTournament(req.doc, req.params.tkey);
  if (!tournament) return notFound(res, 'Tournament');
  req.t = tournament;
  req.base = `/admin/${tournament.key}`;
  res.locals.adminBase = req.base;
  res.locals.tournament = tournament;
  setNav(req, res, tournament.key);
  next();
}, t);

// Data of the tournament being worked on, as read at the start of this request.
const read = (req) => req.doc.tournaments[req.t.key];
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

  // A blank date means "to be confirmed".
  if (values.date && (!/^\d{4}-\d{2}-\d{2}$/.test(values.date) || isNaN(new Date(`${values.date}T00:00:00Z`)))) errors.push('Date is not valid.');
  if (!values.date && values.homeScore !== null) errors.push('A fixture with a score needs a date.');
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
